import test from "node:test";
import assert from "node:assert/strict";

const MODULE = "edgerunners-2070";
const wrappers = new Map();
const warnings = [];
globalThis.Application = class {};
globalThis.Hooks = { on() {} };
globalThis.libWrapper = { register: (_module, path, wrapper) => wrappers.set(path, wrapper) };
globalThis.foundry = { utils: {
  deepClone: structuredClone,
  getProperty: (document, path) => path.split(".").reduce((value, part) => value?.[part], document),
} };
globalThis.game = { i18n: { localize: (key) => key }, settings: { get: () => false } };
globalThis.ui = { notifications: { warn: (warning) => warnings.push(warning) } };

const { registerGearHooks } = await import("../scripts/gear.js");
registerGearHooks();

function weaponAndAmmo({ count, reserve, chambers, multi = true }) {
  const variety = multi ? "shotgunSlug" : "rifle";
  const ammo = { id: "ammo", name: "Munición básica", type: "ammo", system: { variety, type: "basic", amount: reserve } };
  const weapon = {
    id: "weapon", type: "weapon",
    system: { isRanged: true, ammoVariety: [variety], magazine: { value: count, max: multi ? 2 : 24 } },
    flags: { [MODULE]: {
      schemaVersion: 1,
      capabilities: multi ? [{ id: "chambers", type: "multi-chamber", chambers: 2 }]
        : [{ id: "burst", type: "ammo-per-attack", count: 3 }],
      state: { chambers },
    } },
    getFlag(module, key) { return this.flags[module]?.[key]; },
    getInstalledItems: () => [ammo],
  };
  const actor = {
    items: new Map([[weapon.id, weapon], [ammo.id, ammo]]),
    itemTypes: { ammo: [ammo] },
    async updateEmbeddedDocuments(type, updates) {
      assert.equal(type, "Item");
      for (const { _id, ...changes } of updates) {
        const document = this.items.get(_id);
        for (const [path, value] of Object.entries(changes)) {
          const parts = path.split(".");
          const key = parts.pop();
          parts.reduce((parent, part) => parent[part], document)[key] = value;
        }
      }
    },
  };
  weapon.actor = actor;
  return { weapon, ammo, actor };
}

const reload = (weapon, native = () => assert.fail("La Satara no debe recargar mediante RED")) =>
  wrappers.get("CONFIG.Item.documentClass.prototype.doAction").call(weapon, native, weapon.actor, {
    "data-action": { nodeValue: "reload-ammo" },
  });
const contents = (weapon) => weapon.flags[MODULE].state.chambers;

test("Recargar en la ficha llena las recámaras y descuenta la reserva una vez", async () => {
  const { weapon, ammo } = weaponAndAmmo({ count: 0, reserve: 10, chambers: [null, null] });
  await Promise.all([reload(weapon), reload(weapon)]);
  assert.equal(weapon.system.magazine.value, 2);
  assert.deepEqual(contents(weapon).map((shot) => shot.id), [ammo.id, ammo.id]);
  assert.equal(ammo.system.amount, 8);
});

test("Conserva una recámara con otra munición y no gasta más de la reserva", async () => {
  const shell = { id: "other", system: { variety: "shotgunShell" } };
  const { weapon, ammo } = weaponAndAmmo({ count: 1, reserve: 1, chambers: [shell, null] });
  await reload(weapon);
  assert.deepEqual(contents(weapon).map((shot) => shot.id), [shell.id, ammo.id]);
  assert.equal(weapon.system.magazine.value, 2);
  assert.equal(ammo.system.amount, 0);
});

test("Recupera el cartucho de una recarga nativa anterior sin volver a descontarlo", async () => {
  const { weapon, ammo } = weaponAndAmmo({ count: 1, reserve: 2, chambers: [null, null] });
  await reload(weapon);
  assert.equal(weapon.system.magazine.value, 2);
  assert.deepEqual(contents(weapon).map((shot) => shot.id), [ammo.id, ammo.id]);
  assert.equal(ammo.system.amount, 1);
});

test("Una Satara que RED dejó llena reconoce sus cartuchos aunque no quede reserva", () => {
  const { weapon, actor, ammo } = weaponAndAmmo({ count: 2, reserve: 0, chambers: [null, null] });
  const createRoll = wrappers.get("CONFIG.Item.documentClass.prototype.createRoll");
  let loadedVariety;
  createRoll.call(weapon, () => { loadedVariety = weapon._getLoadedAmmoProp("variety"); }, "attack", actor);
  assert.equal(loadedVariety, ammo.system.variety);
  assert.equal(ammo.system.amount, 0);
});

test("Avisa cuando las recámaras y la reserva están vacías", async () => {
  const { weapon } = weaponAndAmmo({ count: 0, reserve: 0, chambers: [null, null] });
  await reload(weapon);
  assert.equal(warnings.at(-1), "EDGERUNNERS2070.gear.noAmmo");
  assert.deepEqual(contents(weapon), [null, null]);
});

test("El Masamune de Hardpoint sigue usando la recarga de RED", async () => {
  const { weapon, actor } = weaponAndAmmo({ count: 21, reserve: 24, multi: false });
  let calls = 0;
  await reload(weapon, (owner, attributes) => {
    assert.equal(owner, actor);
    assert.equal(attributes["data-action"].nodeValue, "reload-ammo");
    calls += 1;
  });
  assert.equal(calls, 1);
});
