/* Obsidian Encounter Paste
 * Paste a fight copied from Encounter Sheet (Obsidian) and set it up: actor copies in their own folder,
 * click-to-place tokens (hidden or not), a combat with a Lair entry, a GM journal page, and GM whispers
 * for each planned monster's turn, stage changes, regeneration, arrivals and timed events.
 */
(() => {
  const MOD = "obsidian-encounter-paste";
  const FORMAT = "obsidian-encounter";
  const MAX_VERSION = 1;
  const api = () => foundry.applications.api;
  const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));
  const clean = (s) => String(s || "").replace(/\s*\([^)]*\)\s*$/, "").replace(/[’‘]/g, "'").trim();
  const key = (s) => clean(s).toLowerCase();
  const gmIds = () => game.users.filter((u) => u.isGM).map((u) => u.id);
  const isRunner = () => game.users.activeGM?.isSelf;
  /** A compendium index with a few extra fields; falls back to the plain index if a pack's data won't allow them. */
  async function indexOf(pack, fields) {
    try { return await pack.getIndex({ fields }); } catch (e) {
      console.warn(`${MOD} | ${pack.collection}: index fields unavailable`, e);
      try { return await pack.getIndex(); } catch (e2) { return []; }
    }
  }
  const rulesOf = (e) => (e?.system?.source && typeof e.system.source === "object" ? e.system.source.rules || "" : "");
  const bookOf = (e) => (e?.system?.source && typeof e.system.source === "object" ? e.system.source.book || "" : "");
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  // read/write our flags without getFlag/setFlag, which refuse while the module is inactive
  const flag = (doc, k) => foundry.utils.getProperty(doc, `flags.${MOD}.${k}`);
  const setFlag = (doc, k, v) => doc.update({ [`flags.${MOD}.${k}`]: v });

  /* ------------------------------------------------------------------ settings & state */

  function registerSettings() {
    game.settings.register(MOD, "fights", { scope: "world", config: false, type: Object, default: {} });
    game.settings.register(MOD, "choices", { scope: "world", config: false, type: Object, default: {} });
    game.settings.register(MOD, "prefer2014", {
      name: "Prefer 2014 monsters", hint: "When a monster has a 2014 and a 2024 version, pick the 2014 one.",
      scope: "world", config: true, type: Boolean, default: true,
    });
    game.settings.register(MOD, "addPlayers", {
      name: "Add player tokens to the combat", hint: "Start combat also adds the player characters' tokens on the scene.",
      scope: "world", config: true, type: Boolean, default: true,
    });
  }

  const fights = () => foundry.utils.deepClone(game.settings.get(MOD, "fights") || {});
  const getFight = (id) => fights()[id] || null;
  async function saveFight(f) {
    const all = fights();
    all[f.id] = f;
    // keep the 20 most recent fights
    const ids = Object.keys(all).sort((a, b) => (all[b].created || 0) - (all[a].created || 0));
    for (const old of ids.slice(20)) delete all[old];
    await game.settings.set(MOD, "fights", all);
    return f;
  }

  /* ------------------------------------------------------------------ payload */

  const trig = (e) => e.trigger || "round";

  function normalizePayload(p) {
    if (!(p.v >= 1)) throw new Error("This copy has no format version.");
    if (p.v > MAX_VERSION) ui.notifications.warn(`This fight was copied by a newer Encounter Sheet (format ${p.v}). Update this module to use everything in it.`);
    p.groups = (p.groups || []).filter((g) => g && g.count > 0);
    const ids = new Set(p.groups.map((g) => g.id));
    p.events = (p.events || []).filter((e) => e && e.text && (trig(e) === "stage" ? e.stage && ids.has(e.stage.group) : e.round > 0));
    for (const e of p.events) if (e.reveals && !ids.has(e.reveals)) e.reveals = null;
    p.loot = (p.loot || []).filter(Boolean);
    if (!p.groups.length) throw new Error(`"${p.name}" has no monsters.`);
    return p;
  }

  /** One fight, or { batch: [fights] } for a folder of combat plans. */
  function parsePayload(text) {
    let p;
    try { p = JSON.parse(String(text || "").trim()); } catch (e) { throw new Error("That isn't an encounter copied from Obsidian (not valid JSON)."); }
    if (p && p.format === `${FORMAT}-batch`) {
      const batch = [];
      for (const f of p.fights || []) { try { batch.push(normalizePayload(f)); } catch (e) { ui.notifications.warn(e.message); } }
      if (!batch.length) throw new Error("None of the copied fights have monsters.");
      return { batch };
    }
    if (!p || p.format !== FORMAT) throw new Error("That isn't an encounter copied from Obsidian's Copy for Foundry button.");
    return normalizePayload(p);
  }

  const fightId = (p) => foundry.utils.randomID(4) + "-" + String(p.name || "fight").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 30) + "-" + Date.parse(p.made || "") % 1e6;

  /* ------------------------------------------------------------------ actor matching */

  async function candidatesFor(g) {
    const want = new Set([key(g.lookup), key(g.name), key(g.src)].filter(Boolean));
    const out = [];
    for (const a of game.actors) {
      if (a.type !== "npc" || flag(a, "fightId")) continue;
      if (want.has(key(a.name))) out.push({ uuid: a.uuid, name: a.name, where: a.folder ? `World · ${a.folder.name}` : "World", hp: a.system?.attributes?.hp?.max ?? null, rules: rulesOf(a), world: true });
    }
    // monsters that only live as tokens on a map (an adventure's unlinked tokens whose actor was deleted, like Nrak)
    const seen = new Set();
    const scenes = [canvas.scene, ...game.scenes.contents.filter((x) => x !== canvas.scene)].filter(Boolean);
    for (const sc of scenes) for (const t of sc.tokens) {
      const a = t.actor;
      if (!a || a.type !== "npc" || flag(t, "fightId") || flag(a, "fightId")) continue;
      if (t.actorLink && game.actors.get(t.actorId)) continue; // already listed as a world actor
      if (!want.has(key(t.name)) && !want.has(key(a.name))) continue;
      const hp = a.system?.attributes?.hp?.max ?? null;
      const k = `${key(a.name)}|${hp}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ uuid: a.uuid, name: a.name, where: `Token on ${sc.name}`, hp, rules: rulesOf(a), world: true });
    }
    const packs = [];
    const ddb = game.settings.settings.has("ddb-importer.entity-monster-compendium") ? game.settings.get("ddb-importer", "entity-monster-compendium") : null;
    if (ddb && game.packs.get(ddb)) packs.push(game.packs.get(ddb));
    for (const id of ["dnd5e.monsters", "dnd5e.actors24"]) if (game.packs.get(id)) packs.push(game.packs.get(id));
    for (const pack of packs) {
      const idx = await indexOf(pack, ["system.attributes.hp.max", "system.source", "type"]);
      for (const e of idx) {
        if (e.type && e.type !== "npc") continue;
        if (!want.has(key(e.name))) continue;
        out.push({ uuid: e.uuid || `Compendium.${pack.collection}.Actor.${e._id}`, name: e.name, where: `${pack.metadata.label}${bookOf(e) ? ` · ${bookOf(e)}` : ""}`, hp: e.system?.attributes?.hp?.max ?? null, rules: rulesOf(e), world: false });
      }
    }
    const prefer2014 = game.settings.get(MOD, "prefer2014");
    const score = (c) => (g.statHp != null && c.hp === g.statHp ? 4 : 0) + (prefer2014 && c.rules === "2014" ? 2 : 0) + (c.world ? 1 : 0) + (key(c.name) === key(g.lookup) ? 0.5 : 0);
    out.sort((a, b) => score(b) - score(a));
    return out;
  }

  async function pickActor(g) {
    const cands = await candidatesFor(g);
    const remembered = (game.settings.get(MOD, "choices") || {})[key(g.lookup || g.name)];
    const chosen = (remembered && (cands.find((c) => c.uuid === remembered) || (await fromUuid(remembered).catch(() => null) ? { uuid: remembered } : null))) || cands[0] || null;
    return { cands: cands.slice(0, 12), uuid: chosen ? chosen.uuid : null };
  }

  async function rememberChoice(g, uuid) {
    const all = foundry.utils.deepClone(game.settings.get(MOD, "choices") || {});
    all[key(g.lookup || g.name)] = uuid;
    await game.settings.set(MOD, "choices", all);
  }

  /* ------------------------------------------------------------------ actor copies */

  async function ensureFolder(name, parent = null, type = "Actor") {
    const found = game.folders.find((f) => f.type === type && f.name === name && (f.folder?.id ?? null) === (parent ?? null));
    return found || Folder.create({ name, type, folder: parent, color: "#6b3a2a" });
  }

  async function findSpell(name) {
    const packs = [];
    const ddb = game.settings.settings.has("ddb-importer.entity-spell-compendium") ? game.settings.get("ddb-importer", "entity-spell-compendium") : null;
    if (ddb && game.packs.get(ddb)) packs.push(game.packs.get(ddb));
    if (game.packs.get("dnd5e.spells")) packs.push(game.packs.get("dnd5e.spells"));
    const prefer2014 = game.settings.get(MOD, "prefer2014");
    let best = null;
    for (const pack of packs) {
      const idx = await indexOf(pack, ["system.source"]);
      for (const e of idx) {
        if (key(e.name) !== key(name)) continue;
        const sc = (prefer2014 && rulesOf(e) === "2014" ? 2 : 0) + (pack.collection === ddb ? 1 : 0);
        if (!best || sc > best.sc) best = { sc, pack, id: e._id };
      }
    }
    return best ? best.pack.getDocument(best.id) : null;
  }

  /** Replace a copy's prepared spells with the swapped list from Obsidian. Returns names it couldn't find. */
  async function swapSpells(actor, spells) {
    if (!spells || !spells.changed || !(spells.rows || []).length) return [];
    const missing = [];
    const old = actor.items.filter((i) => i.type === "spell" && (i.system.method ?? "spell") === "spell").map((i) => i.id);
    const add = [];
    const slots = {};
    for (const row of spells.rows) {
      if (row.level > 0 && row.slots != null) slots[`system.spells.spell${row.level}.override`] = row.slots;
      for (const name of row.spells || []) {
        const doc = await findSpell(name);
        if (!doc) { missing.push(name); continue; }
        const data = doc.toObject();
        delete data._id;
        foundry.utils.setProperty(data, "system.method", "spell");
        foundry.utils.setProperty(data, "system.prepared", 1);
        add.push(data);
      }
    }
    if (old.length) await actor.deleteEmbeddedDocuments("Item", old);
    if (add.length) await actor.createEmbeddedDocuments("Item", add);
    if (Object.keys(slots).length) await actor.update(slots);
    return missing;
  }

  async function makeCopy(fight, g, uuid, folder) {
    const src = await fromUuid(uuid);
    if (!src) return { error: "not found" };
    const data = src.pack ? game.actors.fromCompendium(src) : src.toObject();
    delete data._id;
    // copied from a map token: carry its art and size over to the new actor
    if (src.isToken && src.token) {
      const t = src.token;
      foundry.utils.setProperty(data, "prototypeToken.texture.src", t.texture?.src || data.img);
      for (const k of ["width", "height", "disposition", "sight", "detectionModes"]) if (t[k] !== undefined) foundry.utils.setProperty(data, `prototypeToken.${k}`, foundry.utils.deepClone(t[k]));
      if (!data.img || /mystery-man/.test(data.img)) data.img = t.texture?.src || data.img;
    }
    data.name = clean(g.name) || data.name;
    data.folder = folder.id;
    data.ownership = { default: 0 };
    foundry.utils.setProperty(data, `flags.${MOD}`, { fightId: fight.id, groupId: g.id });
    foundry.utils.setProperty(data, "prototypeToken.name", data.name);
    foundry.utils.setProperty(data, "prototypeToken.actorLink", false);
    foundry.utils.setProperty(data, "prototypeToken.appendNumber", g.count > 1);
    if (g.hp != null) {
      foundry.utils.setProperty(data, "system.attributes.hp.max", g.hp);
      foundry.utils.setProperty(data, "system.attributes.hp.value", g.hp);
    }
    if (g.ac != null) {
      foundry.utils.setProperty(data, "system.attributes.ac.calc", "flat");
      foundry.utils.setProperty(data, "system.attributes.ac.flat", g.ac);
    }
    const actor = await Actor.implementation.create(data);
    const spellsMissing = await swapSpells(actor, g.spells);
    return { actor, spellsMissing };
  }

  /** Match every group and build its copy in "Encounters / <fight>". */
  async function prepareFight(fight) {
    const root = await ensureFolder("Encounters");
    const folder = await ensureFolder(fight.payload.name, root.id);
    fight.folderId = folder.id;
    for (const g of fight.payload.groups) {
      const st = fight.groups[g.id] || (fight.groups[g.id] = { hidden: !!g.arrives || fight.payload.events.some((e) => e.reveals === g.id), tokenIds: [], sceneId: null });
      const { cands, uuid } = await pickActor(g);
      st.cands = cands;
      st.sourceUuid = uuid;
      st.spellsMissing = [];
      if (!uuid) { st.actorId = null; continue; }
      const res = await makeCopy(fight, g, uuid, folder);
      st.actorId = res.actor ? res.actor.id : null;
      st.spellsMissing = res.spellsMissing || [];
    }
    await saveFight(fight);
    return fight;
  }

  async function rematch(fight, g, uuid) {
    const st = fight.groups[g.id];
    const folder = game.folders.get(fight.folderId) || (await ensureFolder(fight.payload.name, (await ensureFolder("Encounters")).id));
    if (st.actorId && game.actors.get(st.actorId)) await game.actors.get(st.actorId).delete();
    const res = await makeCopy(fight, g, uuid, folder);
    st.sourceUuid = uuid;
    st.actorId = res.actor ? res.actor.id : null;
    st.spellsMissing = res.spellsMissing || [];
    if (!st.cands.some((c) => c.uuid === uuid) && res.actor) {
      const src = await fromUuid(uuid);
      st.cands.unshift({ uuid, name: src?.name || res.actor.name, where: src?.pack ? game.packs.get(src.pack)?.metadata.label : "World", hp: src?.system?.attributes?.hp?.max ?? null });
    }
    await rememberChoice(g, uuid);
    await saveFight(fight);
  }

  /* ------------------------------------------------------------------ placing tokens */

  let placing = null;

  function cancelPlacing(msg) {
    if (!placing) return;
    const p = placing;
    placing = null;
    p.view.removeEventListener("pointerdown", p.onDown, true);
    window.removeEventListener("keydown", p.onKey, true);
    canvas.app.view.style.cursor = "";
    if (msg) ui.notifications.info(msg);
    p.done(false);
  }

  /** Wait for one click on the map. Resolves with a canvas point, or null if cancelled (Esc). */
  function clickOnMap(label) {
    cancelPlacing();
    return new Promise((resolve) => {
      const view = canvas.app.view;
      const onDown = (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        const pt = canvas.canvasCoordinatesFromClient({ x: ev.clientX, y: ev.clientY });
        const p = placing;
        placing = null;
        view.removeEventListener("pointerdown", onDown, true);
        window.removeEventListener("keydown", onKey, true);
        view.style.cursor = "";
        p.done(pt);
      };
      const onKey = (ev) => { if (ev.key === "Escape") { ev.stopPropagation(); cancelPlacing("Placing cancelled."); } };
      placing = { view, onDown, onKey, done: (pt) => resolve(pt || null) };
      view.addEventListener("pointerdown", onDown, true);
      window.addEventListener("keydown", onKey, true);
      view.style.cursor = "crosshair";
      ui.notifications.info(`${label}: click the map where they go (Esc cancels).`);
    });
  }

  /** Free spots for n tokens of a size, spiralling out from a point. */
  function spotsAround(pt, n, wUnits, hUnits) {
    const gs = canvas.grid;
    const sx = gs.sizeX || gs.size, sy = gs.sizeY || gs.size;
    const w = wUnits * sx, h = hUnits * sy;
    const snap = (x, y) => (gs.type === CONST.GRID_TYPES.GRIDLESS ? { x, y } : gs.getSnappedPoint({ x, y }, { mode: CONST.GRID_SNAPPING_MODES.TOP_LEFT_CORNER }));
    const taken = canvas.tokens.placeables.map((t) => t.bounds);
    const out = [];
    const free = (x, y) => {
      const r = new PIXI.Rectangle(x + 2, y + 2, w - 4, h - 4);
      return !taken.some((b) => b.intersects(r)) && !out.some((o) => new PIXI.Rectangle(o.x + 2, o.y + 2, w - 4, h - 4).intersects(r));
    };
    const start = snap(pt.x - w / 2, pt.y - h / 2);
    for (let ring = 0; out.length < n && ring < 30; ring++) {
      for (let dy = -ring; dy <= ring && out.length < n; dy++) {
        for (let dx = -ring; dx <= ring && out.length < n; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
          const s = snap(start.x + dx * w, start.y + dy * h);
          if (free(s.x, s.y)) { out.push(s); taken.push(new PIXI.Rectangle(s.x, s.y, w, h)); }
        }
      }
    }
    return out;
  }

  /* ---------- scattering: random spots in a circle, or through a room (stops at walls and closed doors) */

  const gridless = () => canvas.grid.type === CONST.GRID_TYPES.GRIDLESS;
  const cellSize = () => ({ w: canvas.grid.sizeX || canvas.grid.size, h: canvas.grid.sizeY || canvas.grid.size });
  /** Cell offset {i, j} for a point (gridless maps use a square lattice of grid-size cells). */
  function cellAt(pt) {
    if (!gridless()) return canvas.grid.getOffset(pt);
    const { w, h } = cellSize();
    return { i: Math.floor(pt.y / h), j: Math.floor(pt.x / w) };
  }
  function cellCenter(o) {
    if (!gridless()) return canvas.grid.getCenterPoint(o);
    const { w, h } = cellSize();
    return { x: o.j * w + w / 2, y: o.i * h + h / 2 };
  }
  function cellTopLeft(o) {
    if (!gridless()) return canvas.grid.getTopLeftPoint(o);
    const { w, h } = cellSize();
    return { x: o.j * w, y: o.i * h };
  }
  function cellNeighbors(o) {
    if (!gridless() && canvas.grid.type !== CONST.GRID_TYPES.SQUARE) return canvas.grid.getAdjacentOffsets(o);
    return [{ i: o.i - 1, j: o.j }, { i: o.i + 1, j: o.j }, { i: o.i, j: o.j - 1 }, { i: o.i, j: o.j + 1 }];
  }
  const cellKey = (o) => `${o.i},${o.j}`;
  /** Wall segments that bound a scatter: anything that blocks movement, plus every door whether it's open or not. */
  function scatterWalls() {
    return canvas.scene.walls.contents.filter((w) => w.move > 0 || w.door > 0).map((w) => w.c);
  }
  function segsCross(a, b, _unused, c) {
    const o = (p, q, r) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
    const p1 = { x: c[0], y: c[1] }, p2 = { x: c[2], y: c[3] };
    return o(a, b, p1) !== o(a, b, p2) && o(p1, p2, a) !== o(p1, p2, b);
  }
  /** Is the step between two cell centers blocked by a wall or a door (open or closed)? */
  function blockedBy(walls, a, b) {
    for (const c of walls) if (segsCross(a, b, null, c) ) return true;
    return false;
  }
  /** Does a token box overlap any wall line? */
  function boxHitsWall(walls, x, y, w, h) {
    const pts = [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
    for (const c of walls) {
      const inside = (px, py) => px > x && px < x + w && py > y && py < y + h;
      if (inside(c[0], c[1]) || inside(c[2], c[3])) return true;
      for (let k = 0; k < 4; k++) if (segsCross(pts[k], pts[(k + 1) % 4], null, c)) return true;
    }
    return false;
  }
  /** Regions named "No spawn" mark painted furniture (barrels, tables) that scattering should skip. */
  function noSpawnRegions() {
    return (canvas.regions?.placeables || []).filter((r) => /no[\s_-]*spawn/i.test(r.document.name || ""));
  }
  function inNoSpawn(regions, pt) {
    for (const r of regions) {
      try { if (r.document.testPoint({ x: pt.x, y: pt.y, elevation: r.document.elevation?.bottom ?? 0 })) return true; } catch (e) {
        try { if (r.testPoint?.({ x: pt.x, y: pt.y, elevation: 0 })) return true; } catch (e2) { /* skip */ }
      }
    }
    return false;
  }

  /** Cells reachable from a point without crossing move-blocking walls; optionally only within a radius (px). */
  function reachableCells(pt, radiusPx = Infinity, cap = 5000) {
    const rect = canvas.dimensions.sceneRect;
    const walls = scatterWalls();
    const start = cellAt(pt);
    const seen = new Map([[cellKey(start), start]]);
    const queue = [start];
    let capped = false;
    while (queue.length) {
      const o = queue.shift();
      const c = cellCenter(o);
      for (const n of cellNeighbors(o)) {
        const k = cellKey(n);
        if (seen.has(k)) continue;
        const nc = cellCenter(n);
        if (!rect.contains(nc.x, nc.y)) continue;
        if (Math.hypot(nc.x - pt.x, nc.y - pt.y) > radiusPx) continue;
        if (blockedBy(walls, c, nc)) continue;
        if (seen.size >= cap) { capped = true; continue; }
        seen.set(k, n);
        queue.push(n);
      }
    }
    return { cells: [...seen.values()], capped };
  }

  /** Random, non-overlapping top-left spots for n tokens (w×h cells each) among the given cells. */
  function scatterSpots(cells, n, wUnits = 1, hUnits = 1) {
    const walls = scatterWalls();
    const noSpawn = noSpawnRegions();
    const inRegion = new Set(cells.map(cellKey));
    const { w: cw, h: ch } = cellSize();
    const taken = canvas.tokens.placeables.map((t) => t.bounds);
    const out = [];
    const pool = [...cells];
    for (let i = pool.length - 1; i > 0; i--) { const k = Math.floor(Math.random() * (i + 1)); [pool[i], pool[k]] = [pool[k], pool[i]]; }
    const square = gridless() || canvas.grid.type === CONST.GRID_TYPES.SQUARE;
    for (const o of pool) {
      if (out.length >= n) break;
      // bigger creatures need every cell they cover inside the area
      if (square && (wUnits > 1 || hUnits > 1)) {
        let fits = true;
        for (let di = 0; di < Math.ceil(hUnits) && fits; di++) for (let dj = 0; dj < Math.ceil(wUnits) && fits; dj++) if (!inRegion.has(cellKey({ i: o.i + di, j: o.j + dj }))) fits = false;
        if (!fits) continue;
      }
      const tl = cellTopLeft(o);
      const box = new PIXI.Rectangle(tl.x + 2, tl.y + 2, wUnits * cw - 4, hUnits * ch - 4);
      if (taken.some((b) => b.intersects(box))) continue;
      // keep the whole token off wall lines (a little inset so walls on grid lines don't count)
      const ix = cw * 0.12, iy = ch * 0.12;
      if (boxHitsWall(walls, tl.x + ix, tl.y + iy, wUnits * cw - 2 * ix, hUnits * ch - 2 * iy)) continue;
      // and out of "No spawn" regions: its center and corners (pulled in a quarter) must all be clear
      if (noSpawn.length) {
        const W = wUnits * cw, H = hUnits * ch, qx = W * 0.25, qy = H * 0.25;
        const probe = [{ x: tl.x + W / 2, y: tl.y + H / 2 }, { x: tl.x + qx, y: tl.y + qy }, { x: tl.x + W - qx, y: tl.y + qy }, { x: tl.x + qx, y: tl.y + H - qy }, { x: tl.x + W - qx, y: tl.y + H - qy }];
        if (probe.some((p) => inNoSpawn(noSpawn, p))) continue;
      }
      out.push({ x: tl.x, y: tl.y });
      taken.push(new PIXI.Rectangle(tl.x, tl.y, wUnits * cw, hUnits * ch));
    }
    return out;
  }

  let lastRadiusFt = null;

  /** A circle that follows the mouse (scroll wheel resizes it). Resolves with {pt, radiusPx} on click, or null on Esc. */
  function pickArea(label, count) {
    cancelPlacing();
    const d = canvas.dimensions;
    const pxPerFt = d.size / d.distance;
    const units = d.distance;
    const auto = Math.max(units * 2, Math.ceil(Math.sqrt((count * 3) / Math.PI)) * units);
    let ft = lastRadiusFt || auto;
    const gfx = new PIXI.Graphics();
    const zoom = canvas.stage.scale.x || 1; // keep the outline and label readable at any zoom
    const txt = new PIXI.Text("", { fontFamily: "Signika", fontSize: Math.round(18 / zoom), fontWeight: "bold", fill: 0xffe08a, stroke: 0x000000, strokeThickness: Math.round(5 / zoom) });
    txt.anchor.set(0.5);
    canvas.controls.addChild(gfx, txt);
    let at = canvas.mousePosition ? { ...canvas.mousePosition } : { x: d.sceneRect.center.x, y: d.sceneRect.center.y };
    const draw = () => {
      gfx.clear().lineStyle(Math.max(3, 4 / zoom), 0xffc94a, 1).beginFill(0xffc94a, 0.22).drawCircle(at.x, at.y, ft * pxPerFt).endFill();
      txt.text = `${label} · ${ft} ft (scroll to resize)`;
      txt.position.set(at.x, at.y - ft * pxPerFt - txt.height);
    };
    draw();
    return new Promise((resolve) => {
      const view = canvas.app.view;
      const done = (res) => {
        view.removeEventListener("pointermove", onMove, true);
        view.removeEventListener("pointerdown", onDown, true);
        window.removeEventListener("wheel", onWheel, { capture: true });
        window.removeEventListener("keydown", onKey, true);
        view.style.cursor = "";
        gfx.destroy(); txt.destroy();
        placing = null;
        resolve(res);
      };
      const onMove = (ev) => { at = canvas.canvasCoordinatesFromClient({ x: ev.clientX, y: ev.clientY }); draw(); };
      const onDown = (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault(); ev.stopPropagation();
        at = canvas.canvasCoordinatesFromClient({ x: ev.clientX, y: ev.clientY });
        lastRadiusFt = ft;
        done({ pt: at, radiusPx: ft * pxPerFt });
      };
      const onWheel = (ev) => {
        if (ev.target !== view) return;
        ev.preventDefault(); ev.stopImmediatePropagation();
        ft = Math.max(units, Math.min(units * 60, ft + (ev.deltaY < 0 ? units : -units)));
        draw();
      };
      const onKey = (ev) => { if (ev.key === "Escape") { ev.stopPropagation(); ui.notifications.info("Placing cancelled."); done(null); } };
      placing = { view, onDown, onKey, done: () => done(null) };
      view.addEventListener("pointermove", onMove, true);
      view.addEventListener("pointerdown", onDown, true);
      window.addEventListener("wheel", onWheel, { capture: true, passive: false });
      window.addEventListener("keydown", onKey, true);
      view.style.cursor = "crosshair";
    });
  }

  /** Scatter a group: "area" (circle) or "room" (everything reachable from the click, inside walls). */
  async function scatterGroup(fight, g, mode) {
    const st = fight.groups[g.id];
    const actor = st.actorId && game.actors.get(st.actorId);
    if (!actor) { ui.notifications.warn(`${g.name}: pick an actor first.`); return false; }
    if (!canvas.scene) { ui.notifications.warn("Open a scene first."); return false; }
    const left = g.count - (st.sceneId === canvas.scene.id ? st.tokenIds.filter((id) => canvas.scene.tokens.get(id)).length : 0);
    if (left <= 0) { ui.notifications.info(`${g.name}: all ${g.count} are already on the map.`); return false; }
    const label = `${clean(g.name)} ×${left}`;
    let pt, radiusPx = Infinity;
    if (mode === "area") {
      const res = await pickArea(label, left);
      if (!res) return false;
      ({ pt, radiusPx } = res);
    } else {
      pt = await clickOnMap(`${label}: scatter through the room`);
      if (!pt) return false;
    }
    const { cells, capped } = reachableCells(pt, radiusPx);
    const proto = actor.prototypeToken;
    const spots = scatterSpots(cells, left, proto.width || 1, proto.height || 1);
    if (!spots.length) { ui.notifications.warn(`${g.name}: no free space there.`); return false; }
    if (mode === "room" && capped) ui.notifications.info("No walls close around there, so they're scattered across the open area near your click.");
    return placeGroup(fight, g, spots);
  }

  async function placeGroup(fight, g, positions = null) {
    const st = fight.groups[g.id];
    const actor = st.actorId && game.actors.get(st.actorId);
    if (!actor) { ui.notifications.warn(`${g.name}: pick an actor first.`); return false; }
    if (!canvas.scene) { ui.notifications.warn("Open a scene first."); return false; }
    const left = g.count - (st.sceneId === canvas.scene.id ? st.tokenIds.filter((id) => canvas.scene.tokens.get(id)).length : 0);
    if (left <= 0) { ui.notifications.info(`${g.name}: all ${g.count} are already on the map.`); return false; }
    const pt = positions ? null : await clickOnMap(`${clean(g.name)} ×${left}`);
    if (!positions && !pt) return false;
    const proto = actor.prototypeToken;
    const spots = positions ? positions.slice(0, left) : spotsAround(pt, left, proto.width || 1, proto.height || 1);
    const docs = [];
    // number them ourselves: Foundry's "append number" gives a whole batch the same number
    const already = canvas.scene.tokens.filter((t) => t.actorId === actor.id).length;
    for (const [i, s] of spots.entries()) {
      const td = await actor.getTokenDocument({ x: s.x, y: s.y, hidden: !!st.hidden });
      const data = td.toObject();
      if (g.count > 1) { data.name = `${proto.name} ${already + i + 1}`; data.appendNumber = false; }
      docs.push(data);
    }
    const made = await canvas.scene.createEmbeddedDocuments("Token", docs);
    if (st.sceneId !== canvas.scene.id) st.tokenIds = [];
    st.sceneId = canvas.scene.id;
    st.tokenIds.push(...made.map((t) => t.id));
    // remember where they went, for "Place like last time"
    const memo = foundry.utils.deepClone(flag(canvas.scene, "positions") || {});
    const fk = key(fight.payload.name);
    memo[fk] = memo[fk] || {};
    memo[fk][key(g.name)] = st.tokenIds.map((id) => canvas.scene.tokens.get(id)).filter(Boolean).map((t) => ({ x: t.x, y: t.y }));
    await setFlag(canvas.scene, "positions", memo);
    if (spots.length < left) ui.notifications.warn(`${g.name}: only found room for ${spots.length} of ${left}. Place the rest again.`);
    await saveFight(fight);
    return true;
  }

  const groupTokens = (fight, g) => {
    const st = fight.groups[g.id];
    const scene = st && game.scenes.get(st.sceneId);
    return scene ? st.tokenIds.map((id) => scene.tokens.get(id)).filter(Boolean) : [];
  };

  async function setHidden(fight, g, hidden) {
    const st = fight.groups[g.id];
    st.hidden = hidden;
    const toks = groupTokens(fight, g);
    if (toks.length) await toks[0].parent.updateEmbeddedDocuments("Token", toks.map((t) => ({ _id: t.id, hidden })));
    const combat = fight.combatId && game.combats.get(fight.combatId);
    if (combat) {
      const ids = new Set(toks.map((t) => t.id));
      const up = combat.combatants.filter((c) => ids.has(c.tokenId)).map((c) => ({ _id: c.id, hidden }));
      if (up.length) await combat.updateEmbeddedDocuments("Combatant", up);
    }
    await saveFight(fight);
  }

  async function clearGroup(fight, g) {
    const toks = groupTokens(fight, g);
    if (toks.length) await toks[0].parent.deleteEmbeddedDocuments("Token", toks.map((t) => t.id));
    fight.groups[g.id].tokenIds = [];
    await saveFight(fight);
  }

  /* ------------------------------------------------------------------ battle plans */

  /** Which phase is active: the last one whose entry condition is met (same rule as Encounter Sheet). */
  function phaseIndex(plan, hpPct, round) {
    let idx = 0;
    (plan.phases || []).forEach((ph, i) => {
      if (i === 0) return;
      const prev = plan.phases[i - 1];
      const hpGate = ph.enterHp ?? prev.exitHp;
      const rGate = ph.enterRound ?? prev.exitRound;
      if ((hpGate != null && hpPct <= hpGate) || (rGate != null && round >= rGate)) idx = i;
    });
    return idx;
  }

  const hpPct = (actor) => {
    const hp = actor?.system?.attributes?.hp;
    return hp && hp.max ? Math.round((hp.value / hp.max) * 100) : 100;
  };

  function phaseHtml(ph, turnN) {
    const bits = [];
    const turn = (ph.turns || []).find((t) => t.n === turnN);
    for (const c of ph.cues || []) bits.push(`<li class="oep-cue">“${esc(c)}”</li>`);
    if (turn) bits.push(`<li><b>Turn ${turn.n}:</b> ${esc(turn.text)}</li>`);
    else if ((ph.turns || []).length) bits.push(`<li class="oep-dim">No turn ${turnN} planned in this stage.</li>`);
    if ((ph.leg || []).length) bits.push(`<li><b>Legendary:</b> ${esc(ph.leg.join(", "))}</li>`);
    if ((ph.lair || []).length) bits.push(`<li><b>Lair:</b> ${esc(ph.lair.join(", "))}</li>`);
    for (const t of ph.tactics || []) bits.push(`<li>${esc(t)}</li>`);
    return `<ul class="oep-list">${bits.join("")}</ul>`;
  }

  /* ------------------------------------------------------------------ GM journal */

  function journalHtml(p) {
    const out = [`<p><b>${esc(p.name)}</b>${p.table ? ` · ${esc(p.table)}` : ""}</p>`];
    for (const g of p.groups) {
      out.push(`<h2>${esc(clean(g.name))} ×${g.count}${g.arrives ? ` (arrives round ${g.arrives})` : ""}</h2>`);
      const nums = [];
      nums.push(`HP ${g.hp ?? g.statHp ?? "?"}${g.hp != null ? " (your override)" : ""}`);
      nums.push(`AC ${g.ac ?? g.statAc ?? "?"}${g.ac != null ? " (your override)" : ""}`);
      if (g.cr) nums.push(`CR ${esc(g.cr)}`);
      out.push(`<p>${nums.join(" · ")}</p>`);
      if (g.spells?.changed) out.push(`<p><b>Prepared spells (swapped):</b> ${g.spells.rows.map((r) => `${esc(r.label || (r.level ? `Level ${r.level}` : "Cantrips"))}: ${esc(r.spells.join(", "))}`).join("; ")}</p>`);
      if (g.regen) out.push(`<p><b>Regeneration ${g.regen.hp}:</b> ${esc(g.regen.text)}</p>`);
      if (g.legendary) out.push(`<p><b>Legendary actions (${g.legendary.max}):</b> ${esc(g.legendary.actions.map((a) => `${a.name}${a.cost > 1 ? ` (${a.cost})` : ""}`).join(", "))}</p>`);
      if (g.lair) out.push(`<p><b>Lair actions (initiative 20):</b></p><ul>${g.lair.actions.map((a) => `<li>${a.name ? `<b>${esc(a.name)}.</b> ` : ""}${esc(a.desc)}</li>`).join("")}</ul>`);
      if (g.plan) {
        out.push(`<h3>Battle plan</h3>`);
        for (const ph of g.plan.phases) {
          out.push(`<h4>${esc(ph.title)}${ph.trigger ? ` (${esc(ph.trigger)})` : ""}</h4>`);
          const li = [];
          for (const c of ph.cues) li.push(`<li><i>“${esc(c)}”</i></li>`);
          for (const t of ph.turns) li.push(`<li><b>Turn ${t.n}:</b> ${esc(t.text)}</li>`);
          if (ph.leg.length) li.push(`<li><b>Legendary:</b> ${esc(ph.leg.join(", "))}</li>`);
          if (ph.lair.length) li.push(`<li><b>Lair:</b> ${esc(ph.lair.join(", "))}</li>`);
          for (const t of ph.tactics) li.push(`<li>${esc(t)}</li>`);
          out.push(`<ul>${li.join("")}</ul>`);
        }
      }
    }
    if (p.events.length) {
      out.push(`<h2>Timed events</h2><ul>`);
      for (const e of p.events) {
        const when = trig(e) === "stage" ? `When ${clean(p.groups.find((g) => g.id === e.stage.group)?.name || "?")} reaches ${e.stage.title}` : `Round ${e.round}`;
        const brings = e.reveals && p.groups.find((g) => g.id === e.reveals);
        out.push(`<li><b>${esc(when)}: ${esc(e.text)}</b>${brings ? ` (brings in ${esc(clean(brings.name))} ×${brings.count})` : ""}${e.note ? ` — ${esc(e.note)}` : ""}${e.show ? ` <i>(players see: ${esc(e.playerText || e.text)})</i>` : ""}</li>`);
      }
      out.push(`</ul>`);
    }
    if ((p.loot || []).length) out.push(`<h2>Loot</h2><ul>${p.loot.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`);
    return out.join("\n");
  }

  async function writeJournal(fight) {
    const folder = await ensureFolder("Encounters", null, "JournalEntry");
    const content = journalHtml(fight.payload);
    let je = fight.journalId && game.journal.get(fight.journalId);
    if (je) {
      const page = je.pages.contents[0];
      if (page) await page.update({ "text.content": content });
      else await je.createEmbeddedDocuments("JournalEntryPage", [{ name: "Battle plan", type: "text", text: { content } }]);
    } else {
      je = await JournalEntry.create({ name: `⚔ ${fight.payload.name}`, folder: folder.id, ownership: { default: 0 }, flags: { [MOD]: { fightId: fight.id } }, pages: [{ name: "Battle plan", type: "text", text: { content } }] });
      fight.journalId = je.id;
      await saveFight(fight);
    }
    return je;
  }

  /* ------------------------------------------------------------------ combat */

  async function startCombat(fight) {
    const scene = canvas.scene;
    if (!scene) { ui.notifications.warn("Open the fight's scene first."); return; }
    const p = fight.payload;
    const tokens = p.groups.flatMap((g) => groupTokens(fight, g)).filter((t) => t.parent.id === scene.id);
    if (!tokens.length) { ui.notifications.warn("Place some monsters first."); return; }
    let combat = (fight.combatId && game.combats.get(fight.combatId)) || game.combats.find((c) => c.scene?.id === scene.id && !c.started);
    if (!combat) combat = await Combat.implementation.create({ scene: scene.id, active: true });
    await combat.update({ [`flags.${MOD}.fightId`]: fight.id, active: true });
    const have = new Set(combat.combatants.map((c) => c.tokenId));
    const add = tokens.filter((t) => !have.has(t.id)).map((t) => ({ tokenId: t.id, sceneId: scene.id, actorId: t.actorId, hidden: t.hidden }));
    if (game.settings.get(MOD, "addPlayers")) {
      for (const t of scene.tokens) if (!have.has(t.id) && t.actor?.hasPlayerOwner && t.actor.type === "character") add.push({ tokenId: t.id, sceneId: scene.id, actorId: t.actorId, hidden: t.hidden });
    }
    if (add.length) await combat.createEmbeddedDocuments("Combatant", add);
    const lairGroup = p.groups.find((g) => g.lair && groupTokens(fight, g).length);
    if (lairGroup && !combat.combatants.some((c) => flag(c, "lair"))) {
      const actor = game.actors.get(fight.groups[lairGroup.id].actorId);
      await combat.createEmbeddedDocuments("Combatant", [{ name: `Lair: ${clean(lairGroup.name)}`, img: actor?.img || "icons/svg/castle.svg", initiative: 20, hidden: false, flags: { [MOD]: { lair: true, groupId: lairGroup.id } } }]);
    }
    await combat.rollNPC();
    fight.combatId = combat.id;
    fight.ran = { stages: {}, whispered: {}, fired: [] };
    await saveFight(fight);
    ui.combat.render();
    ui.notifications.info(`Combat ready: ${plural(tokens.length, "monster")}${lairGroup ? " and a Lair entry on 20" : ""}. Begin it from the tracker.`);
  }

  async function whisper(content, flags = {}) {
    return ChatMessage.create({ content: `<div class="oep-card">${content}</div>`, whisper: gmIds(), speaker: { alias: "Encounter" }, flags: { [MOD]: flags } });
  }
  async function announce(content) {
    return ChatMessage.create({ content: `<div class="oep-card oep-public">${content}</div>`, speaker: { alias: "Encounter" } });
  }

  function groupForToken(fight, tokenId) {
    return fight.payload.groups.find((g) => (fight.groups[g.id]?.tokenIds || []).includes(tokenId)) || null;
  }

  // hooks can run side by side (several monsters dropping at once), so "only once" is checked in memory too
  const onceSeen = new Set();
  const once = (fight, k) => {
    const id = `${fight.id}:${k}`;
    if (onceSeen.has(id) || (fight.ran?.fired || []).includes(k)) return false;
    onceSeen.add(id);
    return true;
  };

  const groupById = (fight, id) => fight.payload.groups.find((g) => g.id === id) || null;
  /** "round 3" or "when Strahd reaches Savage" */
  function eventWhen(fight, e) {
    if (trig(e) === "round") return `round ${e.round}`;
    const g = groupById(fight, e.stage.group);
    return `when ${clean(g?.name || "?")} reaches ${e.stage.title}`;
  }

  function revealButton(fight, g) {
    const placed = groupTokens(fight, g).length;
    return placed
      ? `<p>${placed} ${esc(clean(g.name))} placed, hidden.</p><button type="button" data-oep="reveal" data-fight="${fight.id}" data-group="${g.id}"><i class="fa-solid fa-eye"></i> Reveal ${esc(clean(g.name))}</button>`
      : `<p>${esc(clean(g.name))} aren't on the map yet.</p><button type="button" data-oep="open" data-fight="${fight.id}"><i class="fa-solid fa-dragon"></i> Open encounter</button>`;
  }

  /** A timed event happens: whisper you (with a Reveal button if it brings monsters in), and tell the players if it's shown. */
  async function fireEvent(fight, e, r) {
    if (!once(fight, `ev:${e.id}`)) return;
    fight.ran.fired.push(`ev:${e.id}`);
    const head = trig(e) === "stage" ? `${esc(clean(groupById(fight, e.stage.group)?.name || ""))} → ${esc(e.stage.title)}: ${esc(e.text)}` : `⏱ Round ${e.round}${e.round < r ? ` (now ${r})` : ""}: ${esc(e.text)}`;
    const g = e.reveals && groupById(fight, e.reveals);
    await whisper(`<h3>${head}</h3>${e.note ? `<p>${esc(e.note)}</p>` : ""}${g ? revealButton(fight, g) : ""}`);
    if (e.show) await announce(`<p><b>${esc(e.playerText || e.text)}</b>${e.playerText ? " (now)" : "!"}</p>`);
  }

  async function fireStageEvents(fight, groupId, idx, r) {
    for (const e of fight.payload.events) {
      if (trig(e) !== "stage" || e.stage.group !== groupId || e.stage.index > idx || fight.ran.fired.includes(`ev:${e.id}`)) continue;
      await fireEvent(fight, e, r);
    }
  }

  async function onRound(fight, combat) {
    const r = combat.round;
    if (!(r >= 1)) return;
    fight.ran ||= { stages: {}, whispered: {}, fired: [] };
    // at the start: who's waiting, hidden, and when they come in
    const waiting = [];
    for (const g of fight.payload.groups) {
      if (g.arrives && g.arrives > r) waiting.push([g, `round ${g.arrives}`]);
      const ev = fight.payload.events.find((e) => e.reveals === g.id && !fight.ran.fired.includes(`ev:${e.id}`));
      if (ev && !(g.arrives && g.arrives > r)) waiting.push([g, eventWhen(fight, ev)]);
    }
    if (waiting.length && once(fight, "waiting")) {
      fight.ran.fired.push("waiting");
      await whisper(`<h3>Waiting in hiding</h3><ul class="oep-list">${waiting.map(([g, when]) => `<li><b>${esc(clean(g.name))} ×${g.count}</b>: ${esc(when)}${groupTokens(fight, g).length ? ", placed hidden" : ", <i>not on the map yet</i>"}</li>`).join("")}</ul><p class="oep-dim">You'll get a Reveal button when they come in.</p>`);
    }
    // monsters arriving this round (or earlier, if this combat was linked late)
    for (const g of fight.payload.groups) {
      if (!g.arrives || g.arrives > r || !once(fight, `arr:${g.id}`)) continue;
      fight.ran.fired.push(`arr:${g.id}`);
      const placed = groupTokens(fight, g).length;
      await whisper(`<h3>Round ${g.arrives}${g.arrives < r ? ` (now ${r})` : ""}: ${esc(clean(g.name))} ×${g.count} arrive</h3>${placed ? `<p>${placed} placed, hidden.</p><button type="button" data-oep="reveal" data-fight="${fight.id}" data-group="${g.id}"><i class="fa-solid fa-eye"></i> Reveal</button>` : `<p>Not on the map yet.</p>`}<button type="button" data-oep="open" data-fight="${fight.id}"><i class="fa-solid fa-dragon"></i> Open encounter</button>`);
    }
    // timed events on a round (stage events fire when the stage changes)
    for (const e of fight.payload.events) {
      if (trig(e) !== "round") continue;
      const left = e.round - r;
      if (left <= 0 && !fight.ran.fired.includes(`ev:${e.id}`)) {
        await fireEvent(fight, e, r);
      } else if (left > 0 && e.show) {
        await announce(`<p>${e.playerText ? `${esc(e.playerText)} (${plural(left, "round")})` : `${esc(e.text)}: ${plural(left, "round")}`}</p>`);
      }
    }
    await saveFight(fight);
  }

  const isLegendarySlot = (c) => !!foundry.utils.getProperty(c, "flags.niks-dnd5e-tweaks.isLegendaryPlaceholder");

  /** Legendary monsters in this fight that are on the map, alive and visible, with their uses left. */
  function legendaryBosses(fight) {
    const out = [];
    for (const g of fight.payload.groups) {
      if (!g.legendary) continue;
      for (const t of groupTokens(fight, g)) {
        const a = t.actor;
        if (!a || t.hidden || (a.system.attributes.hp.value ?? 1) <= 0) continue;
        const la = a.system.resources?.legact || {};
        const max = la.max ?? g.legendary.max;
        const left = Math.max(0, max - (la.spent ?? 0));
        out.push({ g, t, a, max, left });
      }
    }
    return out;
  }

  function legendaryHtml(fight, b, r) {
    const st = fight.ran?.stages?.[b.t.id];
    const ph = b.g.plan ? b.g.plan.phases[Math.max(st ? st.idx : 0, phaseIndex(b.g.plan, hpPct(b.a), r))] : null;
    const planned = ph && ph.leg.length ? `<p><b>Planned (${esc(ph.title)}):</b> ${esc(ph.leg.join(", "))}</p>` : "";
    return `<p><b>${esc(b.t.name)}</b>: ${b.left}/${b.max} left</p>${planned}<p class="oep-dim">${esc(b.g.legendary.actions.map((x) => `${x.name}${x.cost > 1 ? ` (${x.cost})` : ""}`).join(" · "))}</p>`;
  }

  async function onTurn(fight, combat) {
    const c = combat.combatant;
    if (!c) return;
    const r = combat.round;
    fight.ran ||= { stages: {}, whispered: {}, fired: [] };
    // a legendary action slot (Nik's DnD5e Tweaks puts one after each turn)
    if (isLegendarySlot(c)) {
      const after = combat.combatants.get(foundry.utils.getProperty(c, "flags.niks-dnd5e-tweaks.afterCombatantId"));
      if (after && flag(after, "lair")) return; // legendary actions follow a creature's turn, not the lair's
      const bosses = legendaryBosses(fight).filter((b) => b.left > 0 && b.t.id !== after?.tokenId);
      if (bosses.length) await whisper(`<h3>Legendary action${after ? `, after ${esc(after.name)}` : ""}</h3>${bosses.map((b) => legendaryHtml(fight, b, r)).join("")}`);
      return;
    }
    // the lair's turn
    if (flag(c, "lair")) {
      const g = fight.payload.groups.find((x) => x.id === flag(c, "groupId"));
      if (!g?.lair) return;
      const boss = groupTokens(fight, g)[0];
      const seen = boss && fight.ran.stages[boss.id];
      const ph = g.plan ? g.plan.phases[Math.max(seen ? seen.idx : 0, phaseIndex(g.plan, hpPct(boss?.actor), r))] : null;
      const want = ph && ph.lair.length ? `<p><b>Planned (${esc(ph.title)}):</b> ${esc(ph.lair.join(", "))}</p>` : "";
      await whisper(`<h3>Lair action: ${esc(clean(g.name))}</h3>${want}<ul class="oep-list">${g.lair.actions.map((a) => `<li>${a.name ? `<b>${esc(a.name)}.</b> ` : ""}${esc(a.desc)}</li>`).join("")}</ul>`);
      return;
    }
    const g = groupForToken(fight, c.tokenId);
    if (!g) return;
    const actor = c.token?.actor;
    // regeneration
    if (g.regen && actor && actor.system.attributes.hp.value < actor.system.attributes.hp.max) {
      const hp = actor.system.attributes.hp;
      const down = g.regen.needsHp && hp.value <= 0;
      await whisper(`<h3>${esc(c.name)}: regeneration</h3><p>${hp.value}/${hp.max} HP. ${down ? "At 0 HP, so it doesn't regenerate." : `Regains ${g.regen.hp} HP unless it was blocked${g.regen.blockedBy.length ? ` (${esc(g.regen.blockedBy.join(", "))} damage since its last turn)` : ""}.`}</p>${down ? "" : `<button type="button" data-oep="regen" data-scene="${c.sceneId}" data-token="${c.tokenId}" data-hp="${g.regen.hp}"><i class="fa-solid fa-heart-pulse"></i> Regenerate +${g.regen.hp}</button><button type="button" data-oep="blocked"><i class="fa-solid fa-ban"></i> Blocked</button>`}`);
    }
    // mob attacks (DMG mob rule), once per group per round
    if (g.mob && (g.attacks || []).length && !fight.ran.whispered[`mob:${g.id}:${r}`]) {
      fight.ran.whispered[`mob:${g.id}:${r}`] = true;
      await whisper(mobHtml(fight, combat, g));
      await saveFight(fight);
    }
    // the battle plan, once per group per round
    if (g.plan && actor) {
      const wk = `${g.id}:${r}`;
      if (fight.ran.whispered[wk]) return;
      fight.ran.whispered[wk] = true;
      const pct = hpPct(actor);
      const st = (fight.ran.stages[c.tokenId] ||= { idx: 0, since: 1 });
      const idx = Math.max(st.idx, phaseIndex(g.plan, pct, r));
      if (st.idx !== idx) { st.idx = idx; st.since = r; await fireStageEvents(fight, g.id, idx, r); }
      const ph = g.plan.phases[idx];
      const turnN = r - st.since + 1;
      await whisper(`<h3>Round ${r}: ${esc(g.count > 1 ? `${clean(g.name)} (group)` : c.name)} · ${esc(ph.title)}</h3><p class="oep-dim">${pct}% HP${g.plan.phases.length > 1 ? ` · stage ${idx + 1} of ${g.plan.phases.length}` : ""}</p>${phaseHtml(ph, turnN)}`);
      await saveFight(fight);
    }
  }

  /** DMG mob rule: attackers needed per hit from the d20 roll needed. */
  function mobPer(toHit, ac) {
    const need = ac - toHit;
    return need <= 5 ? 1 : need <= 12 ? 2 : need <= 14 ? 3 : need <= 16 ? 4 : need <= 18 ? 5 : need <= 19 ? 10 : 20;
  }

  function mobHtml(fight, combat, g) {
    const alive = groupTokens(fight, g).filter((t) => !t.hidden && (t.actor?.system.attributes.hp.value ?? 1) > 0).length;
    const a = [...g.attacks].sort((x, y) => (y.avg || 0) - (x.avg || 0))[0];
    const pcs = combat.combatants.filter((c) => c.actor?.type === "character" && c.actor.hasPlayerOwner && !c.defeated);
    const rows = pcs.map((c) => {
      const ac = c.actor.system.attributes.ac.value;
      const per = mobPer(a.toHit, ac);
      const hits = Math.floor(alive / per);
      return `<tr><td>${esc(c.name)}</td><td>${ac}</td><td>${per}</td><td><b>${hits}</b></td><td>${a.avg != null ? Math.floor(hits * a.avg) : "?"}</td></tr>`;
    }).join("");
    return `<h3>${esc(clean(g.name))} mob: ${alive} up</h3><p>${esc(a.name)} ${a.toHit >= 0 ? "+" : ""}${a.toHit}, ${esc(a.dmg)}${a.avg != null ? ` (${a.avg} avg)` : ""}</p>${rows ? `<table class="oep-mob"><tr><th>Target</th><th>AC</th><th>Per hit</th><th>Hits</th><th>Dmg</th></tr>${rows}</table><p class="oep-dim">"Per hit" = attackers needed for one hit. Hits and damage assume all ${alive} attack that target; with fewer, divide by "per hit".</p>` : `<p class="oep-dim">No player characters in the combat to check against.</p>`}`;
  }

  /* ---------- loot when the fight's over */

  /** Every monster that's in the fight (on the map, not hidden) is at 0 HP or marked defeated. */
  function allDown(fight) {
    const combat = fight.combatId && game.combats.get(fight.combatId);
    const toks = fight.payload.groups.flatMap((g) => groupTokens(fight, g)).filter((t) => !t.hidden);
    if (!toks.length) return false;
    return toks.every((t) => (t.actor?.system.attributes.hp.value ?? 1) <= 0 || combat?.combatants.find((c) => c.tokenId === t.id)?.defeated);
  }

  const lootHtml = (fight) => `<ul class="oep-list">${fight.payload.loot.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`;

  async function maybeLoot(fight, why) {
    if (!(fight.payload.loot || []).length) return;
    fight.ran ||= { stages: {}, whispered: {}, fired: [] };
    if (!once(fight, "loot")) return;
    fight.ran.fired.push("loot");
    await saveFight(fight);
    await whisper(`<h3>Loot: ${esc(fight.payload.name)}</h3><p class="oep-dim">${esc(why)}</p>${lootHtml(fight)}<button type="button" data-oep="share-loot" data-fight="${fight.id}"><i class="fa-solid fa-sack"></i> Share with players</button>`);
  }

  async function shareLoot(fight) {
    await announce(`<p><b>Loot</b></p>${lootHtml(fight)}`);
  }

  /** Stage changes as HP drops: whisper when a planned monster crosses into a new stage. */
  async function onHp(fight, combat, tokenDoc) {
    const g = groupForToken(fight, tokenDoc.id);
    if (!g?.plan || g.plan.phases.length < 2) return;
    fight.ran ||= { stages: {}, whispered: {}, fired: [] };
    const r = Math.max(1, combat.round || 1);
    const pct = hpPct(tokenDoc.actor);
    const st = (fight.ran.stages[tokenDoc.id] ||= { idx: 0, since: 1 });
    const idx = phaseIndex(g.plan, pct, r);
    if (idx <= st.idx) return; // stages only move forward
    const from = g.plan.phases[st.idx];
    st.idx = idx;
    st.since = r;
    const ph = g.plan.phases[idx];
    await whisper(`<h3>${esc(tokenDoc.name)}: ${esc(from.title)} → ${esc(ph.title)}</h3><p class="oep-dim">${pct}% HP${ph.trigger ? ` · ${esc(ph.trigger)}` : ""}</p>${phaseHtml(ph, 1)}`);
    await fireStageEvents(fight, g.id, idx, r);
    await saveFight(fight);
  }

  /** A combat made some other way (the tracker's own buttons): find the fight whose tokens are in it, link it, add the Lair entry. */
  async function linkCombat(combat) {
    const toks = new Set(combat.combatants.map((c) => c.tokenId).filter(Boolean));
    if (!toks.size) return null;
    const fight = Object.values(fights()).sort((a, b) => (b.created || 0) - (a.created || 0))
      .find((f) => Object.values(f.groups || {}).some((st) => (st.tokenIds || []).some((id) => toks.has(id))));
    if (!fight) return null;
    await combat.update({ [`flags.${MOD}.fightId`]: fight.id });
    fight.combatId = combat.id;
    fight.ran ||= { stages: {}, whispered: {}, fired: [] };
    await saveFight(fight);
    const lairGroup = fight.payload.groups.find((g) => g.lair && groupTokens(fight, g).length);
    if (lairGroup && !combat.combatants.some((c) => flag(c, "lair"))) {
      const actor = game.actors.get(fight.groups[lairGroup.id].actorId);
      await combat.createEmbeddedDocuments("Combatant", [{ name: `Lair: ${clean(lairGroup.name)}`, img: actor?.img || "icons/svg/castle.svg", initiative: 20, hidden: false, flags: { [MOD]: { lair: true, groupId: lairGroup.id } } }]);
    }
    ui.notifications.info(`Encounter: linked this combat to "${fight.payload.name}".`);
    return fight;
  }

  function registerRuntime() {
    hookIds.push(["updateCombat", Hooks.on("updateCombat", async (combat, changed) => {
      if (!isRunner() || !combat.started) return;
      let id = flag(combat, "fightId");
      if (!id || !getFight(id)) {
        const linked = await linkCombat(combat);
        if (!linked) return;
        id = linked.id;
        await onRound(getFight(id), combat); // catch up: who's waiting, anyone already due
      }
      const fight = id && getFight(id);
      if (!fight) return;
      if ("round" in changed) await onRound(fight, combat);
      if ("round" in changed || "turn" in changed) await onTurn(getFight(id), combat);
      if (EncounterWindow.instance?.fightId === id) EncounterWindow.instance.render();
    })]);
    hookIds.push(["updateActor", Hooks.on("updateActor", async (actor, changed) => {
      if (!isRunner() || !foundry.utils.hasProperty(changed, "system.attributes.hp")) return;
      const tok = actor.token;
      if (!tok) return;
      const combat = game.combats.find((c) => c.started && flag(c, "fightId") && c.combatants.some((x) => x.tokenId === tok.id));
      const fight = combat && getFight(flag(combat, "fightId"));
      if (fight) await onHp(fight, combat, tok);
      const f2 = combat && getFight(flag(combat, "fightId"));
      if (f2 && allDown(f2)) await maybeLoot(f2, "Every monster is down.");
    })]);
    hookIds.push(["updateCombatant", Hooks.on("updateCombatant", async (cb, changed) => {
      if (!isRunner() || !("defeated" in changed)) return;
      const fight = getFight(flag(cb.parent, "fightId"));
      if (fight && allDown(fight)) await maybeLoot(fight, "Every monster is down.");
    })]);
    hookIds.push(["deleteCombat", Hooks.on("deleteCombat", async (combat) => {
      if (!isRunner()) return;
      const fight = getFight(flag(combat, "fightId"));
      if (fight) await maybeLoot(fight, "The combat ended.");
    })]);
    hookIds.push(["renderChatMessageHTML", Hooks.on("renderChatMessageHTML", (msg, html) => {
      if (!game.user.isGM) return;
      html.querySelectorAll("[data-oep]").forEach((b) => b.addEventListener("click", (ev) => onCardButton(ev, msg)));
    })]);
  }

  async function onCardButton(ev, msg) {
    ev.preventDefault();
    const b = ev.currentTarget;
    const act = b.dataset.oep;
    if (act === "open") return EncounterWindow.open(b.dataset.fight);
    if (act === "reveal") {
      const fight = getFight(b.dataset.fight);
      const g = fight?.payload.groups.find((x) => x.id === b.dataset.group);
      if (g) await setHidden(fight, g, false);
      b.disabled = true;
      return;
    }
    if (act === "regen") {
      const tok = game.scenes.get(b.dataset.scene)?.tokens.get(b.dataset.token);
      const a = tok?.actor;
      if (!a) return;
      const hp = a.system.attributes.hp;
      const to = Math.min(hp.max, hp.value + Number(b.dataset.hp));
      await a.update({ "system.attributes.hp.value": to });
      b.closest(".oep-card").querySelectorAll("button").forEach((x) => (x.disabled = true));
      ui.notifications.info(`${tok.name} regenerates to ${to}/${hp.max} HP.`);
      return;
    }
    if (act === "share-loot") {
      const fight = getFight(b.dataset.fight);
      if (fight) await shareLoot(fight);
      b.disabled = true;
      return;
    }
    if (act === "blocked") {
      b.closest(".oep-card").querySelectorAll("button").forEach((x) => (x.disabled = true));
      ui.notifications.info("Regeneration blocked this turn.");
    }
  }

  /* ------------------------------------------------------------------ the encounter window */

  class EncounterWindow extends api().ApplicationV2 {
    static instance = null;
    static DEFAULT_OPTIONS = {
      id: "oep-window",
      classes: ["oep-window"],
      window: { title: "Encounter", icon: "fa-solid fa-dragon", minimizable: true, resizable: true },
      position: { width: 460, height: "auto" },
    };

    static async open(fightId) {
      const w = EncounterWindow.instance || new EncounterWindow();
      EncounterWindow.instance = w;
      w.fightId = fightId;
      await w.render({ force: true });
      if (w.minimized) await w.maximize();
      return w;
    }

    get title() { const f = getFight(this.fightId); return f ? `Encounter: ${f.payload.name}` : "Encounter"; }

    async _renderHTML() {
      const fight = getFight(this.fightId);
      if (!fight) return `<p>That fight is gone.</p>`;
      const p = fight.payload;
      const combat = fight.combatId && game.combats.get(fight.combatId);
      const round = combat?.started ? combat.round : 0;
      const memo = canvas.scene ? flag(canvas.scene, "positions")?.[key(p.name)] : null;
      const rows = p.groups.map((g) => {
        const st = fight.groups[g.id] || {};
        const actor = st.actorId && game.actors.get(st.actorId);
        const toks = groupTokens(fight, g);
        const onHere = toks.filter((t) => t.parent.id === canvas.scene?.id).length;
        const opts = (st.cands || []).map((c) => `<option value="${esc(c.uuid)}" ${c.uuid === st.sourceUuid ? "selected" : ""}>${esc(c.name)} · ${esc(c.where)}${c.hp != null ? ` · ${c.hp} HP` : ""}${c.rules ? ` · ${c.rules}` : ""}</option>`).join("");
        const badges = [];
        if (g.arrives) badges.push(`<span class="oep-badge" title="Joins on this round">Rd ${g.arrives}${round && g.arrives > round ? ` · in ${g.arrives - round}` : ""}</span>`);
        if (g.mob) badges.push(`<span class="oep-badge">mob</span>`);
        if (g.plan) badges.push(`<span class="oep-badge" title="Has a battle plan">plan</span>`);
        if (g.regen) badges.push(`<span class="oep-badge" title="${esc(g.regen.text)}">regen ${g.regen.hp}</span>`);
        if (g.lair) badges.push(`<span class="oep-badge">lair</span>`);
        const warn = [];
        if (!actor) warn.push(`No actor found. Drag one onto this row.`);
        if ((st.spellsMissing || []).length) warn.push(`Spells not found: ${esc(st.spellsMissing.join(", "))}`);
        const placeBtn = !actor ? "" : onHere >= g.count
          ? `<button type="button" data-act="clear" title="Remove these tokens from the map"><i class="fa-solid fa-xmark"></i></button>`
          : `<button type="button" data-act="place" class="oep-place" data-tooltip="Click the map: they go in a tight group there"><i class="fa-solid fa-location-crosshairs"></i> Place${onHere ? ` ${g.count - onHere} more` : ""}</button>`
            + `<button type="button" data-act="scatter-area" class="oep-place oep-icon" data-tooltip="Scatter in an area: a circle follows your mouse (scroll to resize), click to drop them at random inside it"><i class="fa-solid fa-circle-dot"></i></button>`
            + `<button type="button" data-act="scatter-room" class="oep-place oep-icon" data-tooltip="Scatter through a room: click inside a room and they spread at random up to its walls and closed doors"><i class="fa-solid fa-door-closed"></i></button>`;
        return `<li class="oep-group ${actor ? "" : "is-missing"}" data-group="${g.id}">
          <div class="oep-row">
            <span class="oep-name">${esc(clean(g.name))} <b>×${g.count}</b></span>
            ${badges.join("")}
            <span class="oep-gap"></span>
            <button type="button" data-act="hide" class="oep-eye ${st.hidden ? "is-hidden" : ""}" title="${st.hidden ? "Hidden: placed tokens are hidden. Click to reveal." : "Visible. Click to hide."}"><i class="fa-solid ${st.hidden ? "fa-eye-slash" : "fa-eye"}"></i> ${st.hidden ? "Hidden" : "Visible"}</button>
            ${placeBtn}
          </div>
          <div class="oep-row oep-sub">
            ${opts ? `<select data-act="match">${opts}</select>` : `<span class="oep-dim">Drag an actor here</span>`}
            ${actor ? `<a data-act="sheet" title="Open the copy">${(g.hp ?? actor.system.attributes.hp.max)} HP · AC ${g.ac ?? actor.system.attributes.ac.value}</a>` : ""}
            ${onHere ? `<span class="oep-dim">${onHere}/${g.count} placed</span>` : ""}
          </div>
          ${warn.map((w) => `<div class="oep-warn">${w}</div>`).join("")}
        </li>`;
      }).join("");
      const fired = new Set(fight.ran?.fired || []);
      const evs = [...p.events].sort((a, b) => (trig(a) === "round" ? a.round : 99) - (trig(b) === "round" ? b.round : 99)).map((e) => {
        const done = fired.has(`ev:${e.id}`);
        let when;
        if (done) when = "done";
        else if (trig(e) === "stage") when = eventWhen(fight, e);
        else { const left = round ? e.round - round : null; when = left == null ? `round ${e.round}` : left > 0 ? `in ${plural(left, "round")}` : "this round"; }
        const brings = e.reveals && groupById(fight, e.reveals);
        return `<li class="oep-event ${done ? "is-done" : ""}" data-event="${e.id}"><span class="oep-when">${esc(when)}</span><span class="oep-name">${esc(e.text)}${brings ? ` <span class="oep-dim">(brings in ${esc(clean(brings.name))})</span>` : ""}</span><label title="Players see a countdown in chat"><input type="checkbox" data-act="show" ${e.show ? "checked" : ""}> Show players</label></li>`;
      }).join("");
      return `<div class="oep-body">
        <p class="oep-dim">${esc(p.table || "")}${p.table ? " · " : ""}${plural(p.groups.reduce((s, g) => s + g.count, 0), "monster")}${round ? ` · round ${round}` : ""}. Minimize this while you set up the map. Click Place, then click the map.</p>
        <ul class="oep-groups">${rows}</ul>
        ${memo ? `<button type="button" data-act="memo" class="oep-wide"><i class="fa-solid fa-clock-rotate-left"></i> Place everything like last time</button>` : ""}
        ${evs ? `<h4>Timed events</h4><ul class="oep-events">${evs}</ul>` : ""}
        ${(p.loot || []).length ? `<h4>Loot</h4><div class="oep-loot">${lootHtml(fight)}<button type="button" data-act="share-loot"><i class="fa-solid fa-sack"></i> Share with players</button></div>` : ""}
        <div class="oep-foot">
          <button type="button" data-act="cleanup" class="oep-danger" data-tooltip="Delete this fight's tokens, combat, actor copies and battle plan page"><i class="fa-solid fa-broom"></i> Clean up</button>
          <span class="oep-gap"></span>
          <button type="button" data-act="folder"><i class="fa-solid fa-folder-open"></i> Actor folder</button>
          <button type="button" data-act="journal"><i class="fa-solid fa-book-open"></i> Battle plan</button>
          <button type="button" data-act="combat" class="oep-cta"><i class="fa-solid fa-swords"></i> ${fight.combatId && game.combats.get(fight.combatId) ? "Update combat" : "Start combat"}</button>
        </div>
      </div>`;
    }

    _replaceHTML(result, content) { content.innerHTML = result; }

    _onRender() {
      const el = this.element;
      el.querySelectorAll("[data-act]").forEach((n) => {
        const evName = n.tagName === "SELECT" || n.type === "checkbox" ? "change" : "click";
        n.addEventListener(evName, (ev) => this._onAction(ev, n.dataset.act));
      });
      el.querySelectorAll(".oep-group").forEach((li) => {
        li.addEventListener("dragover", (ev) => ev.preventDefault());
        li.addEventListener("drop", (ev) => this._onDrop(ev, li.dataset.group));
      });
    }

    async _onDrop(ev, groupId) {
      ev.preventDefault();
      const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(ev);
      if (data?.type !== "Actor" || !data.uuid) return;
      const fight = getFight(this.fightId);
      const g = fight.payload.groups.find((x) => x.id === groupId);
      await rematch(fight, g, data.uuid);
      this.render();
    }

    async _onAction(ev, act) {
      ev.preventDefault();
      const fight = getFight(this.fightId);
      if (!fight) return;
      const li = ev.currentTarget.closest("[data-group]");
      const g = li && fight.payload.groups.find((x) => x.id === li.dataset.group);
      try {
        if (act === "place" || act === "scatter-area" || act === "scatter-room") {
          await this.minimize();
          const ok = act === "place" ? await placeGroup(fight, g) : await scatterGroup(fight, g, act === "scatter-area" ? "area" : "room");
          await this.maximize();
          if (ok) this.render();
        } else if (act === "hide") {
          await setHidden(fight, g, !fight.groups[g.id].hidden);
          this.render();
        } else if (act === "clear") {
          await clearGroup(fight, g);
          this.render();
        } else if (act === "match") {
          await rematch(fight, g, ev.currentTarget.value);
          this.render();
        } else if (act === "sheet") {
          game.actors.get(fight.groups[g.id].actorId)?.sheet.render(true);
        } else if (act === "memo") {
          const memo = (flag(canvas.scene, "positions") || {})[key(fight.payload.name)] || {};
          for (const gg of fight.payload.groups) {
            const pos = memo[key(gg.name)];
            if (pos && pos.length) await placeGroup(getFight(this.fightId), gg, pos);
          }
          this.render();
        } else if (act === "show") {
          const e = fight.payload.events.find((x) => x.id === ev.currentTarget.closest("[data-event]").dataset.event);
          e.show = ev.currentTarget.checked;
          await saveFight(fight);
        } else if (act === "folder") {
          const f = game.folders.get(fight.folderId);
          ui.sidebar.changeTab("actors", "primary");
          if (f) { f.expanded = true; ui.actors.render(); }
        } else if (act === "journal") {
          (await writeJournal(fight)).sheet.render(true);
        } else if (act === "share-loot") {
          await shareLoot(fight);
        } else if (act === "cleanup") {
          await cleanupFight(fight.id);
        } else if (act === "combat") {
          await writeJournal(fight);
          await startCombat(getFight(this.fightId));
          this.render();
        }
      } catch (e) {
        console.error(`${MOD} |`, e);
        ui.notifications.error(`Encounter: ${e.message || e}`);
        if (this.minimized) this.maximize();
      }
    }
  }

  /* ------------------------------------------------------------------ paste */

  /* ------------------------------------------------------------------ fight list, clean up */

  const recentFights = (n = 20) => Object.values(fights()).sort((a, b) => (b.created || 0) - (a.created || 0)).slice(0, n);
  const fightScene = (f) => Object.values(f.groups || {}).map((st) => (st.tokenIds || []).length && st.sceneId && game.scenes.get(st.sceneId)).find(Boolean) || null;

  function fightListHtml(list, { trash = false } = {}) {
    const when = (t) => new Date(t).toLocaleString([], { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
    const who = (f) => f.payload.groups.map((g) => `${clean(g.name)}${g.count > 1 ? ` ×${g.count}` : ""}${g.arrives ? ` (rd ${g.arrives})` : ""}`).join(", ");
    const summary = (f) => {
      const placed = f.payload.groups.reduce((n, g) => n + groupTokens(f, g).length, 0);
      const scene = fightScene(f);
      const bits = [when(f.created), f.payload.table, placed ? `${placed} placed${scene ? ` on ${scene.name}` : ""}` : "not placed", f.combatId && game.combats.get(f.combatId) ? "in combat" : ""].filter(Boolean);
      return `<div class="oep-dim">${esc(bits.join(" · "))}</div>`;
    };
    return `<ul class="oep-recent">${list.map((f) => `<li><div class="oep-recent-line"><span><a data-fight="${f.id}">${esc(f.payload.name)}</a><span class="oep-recent-who">: ${esc(who(f))}</span></span>${trash ? `<button type="button" class="oep-trash" data-clean="${f.id}" data-tooltip="Clean up this fight"><i class="fa-solid fa-broom"></i></button>` : ""}</div>${summary(f)}</li>`).join("")}</ul>`;
  }

  /** Open a fight's window and show the scene its tokens are on. */
  async function launchFight(id) {
    const f = getFight(id);
    if (!f) return;
    const scene = fightScene(f);
    if (scene && scene.id !== canvas.scene?.id) await scene.view();
    await EncounterWindow.open(id);
  }

  /** Delete what a fight made (tokens, its combat, actor copies, folder, battle plan page) after asking. */
  async function cleanupFight(id) {
    const f = getFight(id);
    if (!f) return false;
    const tokens = f.payload.groups.flatMap((g) => groupTokens(f, g));
    const actors = game.actors.filter((a) => flag(a, "fightId") === f.id);
    const combat = f.combatId && game.combats.get(f.combatId);
    const journal = f.journalId && game.journal.get(f.journalId);
    const items = [
      tokens.length && `${plural(tokens.length, "token")} on the map`,
      combat && `its combat in the tracker${combat.started ? ` (round ${combat.round})` : ""}`,
      actors.length && `${plural(actors.length, "actor copy").replace("copys", "copies")} and the "${f.payload.name}" folder`,
      journal && `the "${journal.name}" battle plan page`,
    ].filter(Boolean);
    const ok = await api().DialogV2.confirm({
      window: { title: `Clean up "${f.payload.name}"?`, icon: "fa-solid fa-broom" },
      content: `<p>This permanently deletes:</p><ul>${items.map((x) => `<li>${esc(x)}</li>`).join("") || "<li>nothing left but the list entry</li>"}</ul><p class="oep-dim">Your players' tokens and the original monsters aren't touched. Saved positions stay, so "Place like last time" still works if you paste this fight again.</p>`,
      yes: { label: "Clean up", icon: "fa-solid fa-broom" },
      no: { label: "Keep it" },
      rejectClose: false,
    });
    if (!ok) return false;
    const byScene = new Map();
    for (const t of tokens) byScene.set(t.parent, [...(byScene.get(t.parent) || []), t.id]);
    for (const [scene, ids] of byScene) await scene.deleteEmbeddedDocuments("Token", ids);
    if (combat) await combat.delete();
    if (actors.length) await Actor.deleteDocuments(actors.map((a) => a.id));
    const folder = f.folderId && game.folders.get(f.folderId);
    if (folder && !folder.contents.length && !folder.children.length) await folder.delete();
    if (journal) await journal.delete();
    const all = fights();
    delete all[f.id];
    await game.settings.set(MOD, "fights", all);
    if (EncounterWindow.instance?.fightId === f.id) await EncounterWindow.instance.close();
    ui.notifications.info(`Cleaned up "${f.payload.name}".`);
    return true;
  }

  /** The Prepped encounters list: open a fight (and jump to its scene) or clean it up. */
  async function preppedDialog() {
    const list = recentFights();
    if (!list.length) { ui.notifications.info("No prepped encounters yet. Paste one first."); return; }
    const dlg = new (api().DialogV2)({
      window: { title: "Prepped encounters", icon: "fa-solid fa-list" },
      classes: ["oep-paste", "oep-prepped"],
      position: { width: 480 },
      content: fightListHtml(list, { trash: true }),
      buttons: [{ action: "close", label: "Close", default: true }],
    });
    await dlg.render({ force: true });
    const el = dlg.element;
    el.querySelectorAll("[data-fight]").forEach((a) => a.addEventListener("click", async () => { await dlg.close(); launchFight(a.dataset.fight); }));
    el.querySelectorAll("[data-clean]").forEach((b) => b.addEventListener("click", async () => {
      if (await cleanupFight(b.dataset.clean)) { await dlg.close(); if (recentFights().length) preppedDialog(); }
    }));
  }

  /** An earlier paste of the same Obsidian plan (same note, else same name), so a re-copy updates it instead of adding another. */
  function previousFight(p) {
    const all = Object.values(fights());
    const src = p.source && String(p.source);
    const same = (f) => f.payload && f.payload.name === p.name;
    const fromSrc = (f) => f.payload && src && f.payload.source === src;
    // a combat plan note holds one fight, so a renamed plan still updates its earlier paste; a random-encounter table holds many, so match its rows by name too
    const onePerNote = src && /(^|\/)(Combat plans|Fights)\//.test(src);
    return all.find((f) => fromSrc(f) && same(f)) || (onePerNote && all.find(fromSrc)) || (!src && all.find((f) => same(f) && !f.payload.source)) || null;
  }
  /** A fight for this payload: the earlier one (its tokens on the map noted, to be swapped for the new copies), or a new one. */
  async function freshFight(p) {
    const prev = previousFight(p);
    if (!prev) return { fight: { id: fightId(p), payload: p, groups: {}, created: Date.now() }, updated: false, moves: {}, oldActors: [] };
    const moves = {};
    const oldActors = [];
    for (const [gid, st] of Object.entries(prev.groups || {})) {
      if (st.actorId && game.actors.get(st.actorId)) oldActors.push(st.actorId);
      const scene = st.sceneId && game.scenes.get(st.sceneId);
      const toks = scene ? (st.tokenIds || []).map((id) => scene.tokens.get(id)).filter(Boolean) : [];
      if (toks.length) moves[gid] = { sceneId: scene.id, toks: toks.map((t) => ({ id: t.id, x: t.x, y: t.y, elevation: t.elevation, hidden: t.hidden, name: t.name })) };
    }
    const keep = {};
    for (const gid of Object.keys(moves)) keep[gid] = { hidden: prev.groups[gid].hidden, tokenIds: [], sceneId: null };
    const fight = { id: prev.id, payload: p, groups: keep, created: Date.now(), journalId: prev.journalId, folderId: prev.folderId };
    return { fight, updated: true, moves, oldActors };
  }

  /** After a re-paste: put the new copies where the old tokens stood (same spots, names, hidden), then drop the old copies. */
  async function swapTokens(fight, moves, oldActors) {
    let swapped = 0, removed = 0;
    for (const [gid, mv] of Object.entries(moves)) {
      const scene = game.scenes.get(mv.sceneId);
      if (!scene) continue;
      const g = fight.payload.groups.find((x) => x.id === gid);
      const st = g && fight.groups[gid];
      const actor = st && st.actorId && game.actors.get(st.actorId);
      const oldIds = mv.toks.map((t) => t.id).filter((id) => scene.tokens.get(id));
      if (!actor) { if (oldIds.length) { await scene.deleteEmbeddedDocuments("Token", oldIds); removed += oldIds.length; } continue; }
      const docs = [];
      for (const t of mv.toks.slice(0, g.count)) {
        const data = (await actor.getTokenDocument({ x: t.x, y: t.y, elevation: t.elevation, hidden: t.hidden })).toObject();
        if (g.count > 1 && t.name) { data.name = t.name; data.appendNumber = false; }
        docs.push(data);
      }
      if (oldIds.length) await scene.deleteEmbeddedDocuments("Token", oldIds);
      const made = docs.length ? await scene.createEmbeddedDocuments("Token", docs) : [];
      st.sceneId = scene.id;
      st.tokenIds = made.map((t) => t.id);
      swapped += made.length;
      removed += Math.max(0, oldIds.length - made.length);
    }
    for (const id of oldActors) {
      const a = game.actors.get(id);
      if (a && !Object.values(fight.groups).some((st) => st.actorId === id)) await a.delete();
    }
    await saveFight(fight);
    return { swapped, removed };
  }

  async function pasteDialog() {
    const recent = recentFights(8);
    const list = recent.length ? `<p class="oep-dim">Or reopen:</p>${fightListHtml(recent)}` : "";
    let reopened = false;
    const text = await api().DialogV2.prompt({
      window: { title: "Paste encounter", icon: "fa-solid fa-paste" },
      classes: ["oep-paste"],
      content: `<p>In Obsidian, click <b>Copy for Foundry</b> on a combat plan or a random-encounter row, then paste here.</p><textarea name="payload" rows="8" placeholder='{"format":"obsidian-encounter", …}' autofocus></textarea>${list}`,
      ok: { label: "Set up encounter", icon: "fa-solid fa-dragon", callback: (event, button) => button.form.elements.payload.value },
      render: (event, dialog) => {
        const el = dialog.element || dialog;
        el.querySelectorAll("[data-fight]").forEach((a) => a.addEventListener("click", () => { reopened = true; dialog.close(); launchFight(a.dataset.fight); }));
      },
      rejectClose: false,
    });
    if (reopened || !text) return;
    let payload;
    try { payload = parsePayload(text); } catch (e) { ui.notifications.error(e.message); return; }
    if (payload.batch) {
      ui.notifications.info(`Setting up ${plural(payload.batch.length, "fight")}: finding monsters and making copies…`);
      const missing = [];
      let updatedN = 0;
      for (const p of payload.batch) {
        const { fight, updated, moves, oldActors } = await freshFight(p);
        if (updated) updatedN++;
        await prepareFight(fight);
        await writeJournal(fight);
        if (updated) await swapTokens(fight, moves, oldActors);
        for (const g of p.groups) if (!fight.groups[g.id].actorId) missing.push(`${clean(g.name)} (${p.name})`);
      }
      if (missing.length) ui.notifications.warn(`Couldn't find: ${missing.join(", ")}. Open the fight and drag an actor onto its row.`);
      ui.notifications.info(`${plural(payload.batch.length, "fight")} ready${updatedN ? ` (${updatedN} updated in place)` : ""}.`);
      return preppedDialog();
    }
    const { fight, updated, moves, oldActors } = await freshFight(payload);
    ui.notifications.info(updated ? `Updating "${payload.name}": replacing its monster copies and battle plan…` : `Setting up "${payload.name}": finding monsters and making copies…`);
    await prepareFight(fight);
    await writeJournal(fight);
    if (updated) {
      const { swapped, removed } = await swapTokens(fight, moves, oldActors);
      ui.notifications.info(`Updated "${payload.name}"${swapped ? `: swapped ${plural(swapped, "token")} on the map for the new stats` : ""}${removed ? `, removed ${removed} no longer in the plan` : ""}.`);
    }
    const missing = payload.groups.filter((g) => !fight.groups[g.id].actorId).map((g) => clean(g.name));
    if (missing.length) ui.notifications.warn(`Couldn't find: ${missing.join(", ")}. Drag an actor onto its row.`);
    EncounterWindow.open(fight.id);
  }

  function labelSlots(app, html) {
    const root = html instanceof HTMLElement ? html : html?.[0];
    const combat = app?.viewed;
    if (!root || !combat) return;
    const id = flag(combat, "fightId");
    const fight = id && getFight(id);
    for (const li of root.querySelectorAll("li.combatant[data-combatant-id]")) {
      const c = combat.combatants.get(li.dataset.combatantId);
      if (!c || c.tokenId) continue;
      let tip = null;
      if (isLegendarySlot(c)) {
        const after = combat.combatants.get(foundry.utils.getProperty(c, "flags.niks-dnd5e-tweaks.afterCombatantId"));
        const bosses = fight ? legendaryBosses(fight) : [];
        tip = `Legendary action${after ? ` (after ${after.name})` : ""}${bosses.length ? `: ${bosses.map((b) => `${b.t.name} ${b.left}/${b.max}`).join(", ")}` : ""}`;
      } else if (flag(c, "lair")) {
        tip = `${c.name} (initiative 20)`;
      } else tip = c.name;
      li.dataset.tooltip = tip;
      li.setAttribute("aria-label", tip);
    }
  }

  /* ------------------------------------------------------------------ Copy for Obsidian
   * The other direction: the monsters on a scene (or the selected tokens) as statblocks GM PA can plan with.
   * Each token's own stats are read, so tokens edited on the scene come across as edited. Identical tokens
   * are counted together, and the scene's levels (or named regions) become separate fights.
   */
  const OBS_FORMAT = "foundry-tokens";
  const htmlText = (h) => {
    let t = String(h || "")
      .replace(/@\w+\[[^\]]*\]\{([^}]*)\}/g, "$1")
      .replace(/@\w+\[([^\]]*)\]/g, (m, x) => String(x).split(".").pop())
      .replace(/\[\[\/\w+[^\]]*\]\]\{([^}]*)\}/g, "$1")
      .replace(/\[\[\/(?:r|roll|damage)\s+([^\]]*)\]\]/g, "$1")
      .replace(/\[\[\/item\s+([^\]]+)\]\]/g, (m, x) => String(x).replace(/\s+(?:format|activity)=\S+/g, "").trim().toLowerCase())
      .replace(/&Reference\[[^\]]*\]\{([^}]*)\}/g, "$1")
      .replace(/&Reference\[([^\]\s]*)[^\]]*\]/g, "$1")
      .replace(/\[\[\/\w+[^\]]*\]\]/g, "")
      .replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>\s*<p[^>]*>/gi, "\n").replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&rsquo;/g, "'");
    return t.replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
  };
  const avgOf = (formula) => {
    try { const r = new Roll(String(formula)); const min = r.evaluateSync({ minimize: true }).total; const max = new Roll(String(formula)).evaluateSync({ maximize: true }).total; return Math.floor((min + max) / 2); } catch (e) { return null; }
  };
  const label = (cfg, k) => { const v = cfg?.[k]; return (typeof v === "string" ? v : v?.label) || k; };
  const signed = (n) => (n >= 0 ? `+${n}` : `${n}`);

  /** One activity → statblock text GM PA can read ("+6 to hit … Hit: 7 (1d10 + 2) piercing damage"). */
  function activityText(item, act) {
    const parts = [];
    const dmg = [];
    for (const d of act?.labels?.damage || act?.labels?.damages || []) {
      const f = String(d.formula || "").trim();
      if (!f) continue;
      const avg = avgOf(f);
      dmg.push(`${avg ?? f} (${f}) ${label(CONFIG.DND5E.damageTypes, d.damageType || "")} damage`.replace(/\s+damage$/, " damage"));
    }
    if (act?.type === "attack") {
      const hit = act.labels?.toHit || act.labels?.modifier || "";
      const kind = act.attack?.type?.value === "ranged" ? "Ranged" : "Melee";
      const range = act.labels?.range || item.labels?.range || "";
      parts.push(`${kind} Weapon Attack: ${hit} to hit${range ? `, ${range}` : ""}, one target.${dmg.length ? ` Hit: ${dmg.join(" plus ")}.` : ""}`);
    } else if (act?.type === "save") {
      const dc = act.save?.dc?.value ?? act.labels?.save ?? "";
      const abil = [...(act.save?.ability || [])].map((k) => label(CONFIG.DND5E.abilities, k)).join(" or ");
      parts.push(`DC ${String(dc).replace(/^DC\s*/i, "")} ${abil} saving throw${dmg.length ? `, taking ${dmg.join(" plus ")} on a failed save` : ""}.`);
    } else if (dmg.length) parts.push(`Hit: ${dmg.join(" plus ")}.`);
    return parts.join(" ");
  }

  /** A token's actor as a Fantasy Statblocks statblock. */
  function tokenStatblock(tokenDoc) {
    const a = tokenDoc.actor;
    const s = a.system || {};
    const at = s.attributes || {};
    const sb = {
      name: tokenDoc.name || a.name,
      size: label(CONFIG.DND5E.actorSizes, s.traits?.size || "med"),
      type: s.details?.type?.value || "",
      subtype: s.details?.type?.subtype || "",
      alignment: s.details?.alignment || "",
      ac: at.ac?.value ?? null,
      hp: at.hp?.max ?? at.hp?.value ?? null,
      hit_dice: at.hp?.formula || "",
      speed: Object.entries(at.movement || {}).filter(([k, v]) => typeof v === "number" && v > 0).map(([k, v]) => (k === "walk" ? `${v} ft.` : `${k} ${v} ft.`)).join(", "),
      stats: ["str", "dex", "con", "int", "wis", "cha"].map((k) => s.abilities?.[k]?.value ?? 10),
      saves: [],
      damage_vulnerabilities: "", damage_resistances: "", damage_immunities: "", condition_immunities: "",
      senses: "", languages: "",
      cr: s.details?.cr != null ? String(s.details.cr === 0.125 ? "1/8" : s.details.cr === 0.25 ? "1/4" : s.details.cr === 0.5 ? "1/2" : s.details.cr) : "",
      traits: [], actions: [], bonus_actions: [], reactions: [], legendary_actions: [],
      source: "Foundry",
    };
    for (const k of ["str", "dex", "con", "int", "wis", "cha"]) {
      const ab = s.abilities?.[k];
      if (!ab?.proficient) continue;
      const v = typeof ab.save === "object" ? ab.save?.value : ab.save;
      if (typeof v === "number") sb.saves.push({ [label(CONFIG.DND5E.abilities, k).toLowerCase()]: v });
    }
    const trait = (t, cfg) => [...(t?.value || [])].map((k) => label(cfg, k).toLowerCase()).concat(t?.custom ? String(t.custom).split(/;\s*/) : []).filter(Boolean).join(", ");
    sb.damage_vulnerabilities = trait(s.traits?.dv, CONFIG.DND5E.damageTypes);
    sb.damage_resistances = trait(s.traits?.dr, CONFIG.DND5E.damageTypes);
    sb.damage_immunities = trait(s.traits?.di, CONFIG.DND5E.damageTypes);
    sb.condition_immunities = trait(s.traits?.ci, CONFIG.DND5E.conditionTypes);
    const sen = at.senses?.ranges || at.senses || {};
    sb.senses = Object.entries(sen).filter(([k, v]) => typeof v === "number" && v > 0).map(([k, v]) => `${k} ${v} ft.`).join(", ");
    sb.languages = [...(s.traits?.languages?.value || [])].map((k) => String(k)).join(", ");
    const legMax = s.resources?.legact?.max || 0;
    for (const item of a.items) {
      if (!["weapon", "feat", "spell", "consumable", "equipment"].includes(item.type)) continue;
      if (item.type === "spell" || (item.type === "equipment" && !(item.system.activities?.size))) continue;
      const desc = htmlText(item.system.description?.value || "");
      const acts = [...(item.system.activities?.values?.() || [])];
      const act = acts.find((x) => x.type === "attack") || acts.find((x) => x.type === "save") || acts[0] || null;
      const actType = act?.activation?.type || item.system.activation?.type || "";
      const cost = act?.activation?.value || item.system.activation?.value || 1;
      let name = item.name;
      const uses = item.system.uses;
      if (uses?.recovery?.some?.((r) => r.period === "recharge")) { const r = uses.recovery.find((x) => x.period === "recharge"); name += ` (Recharge ${r.formula || 6}${String(r.formula || 6) === "6" ? "" : "–6"})`; }
      else if (uses?.max && actType) name += ` (${uses.max}/Day)`;
      const lead = acts.length ? [act, ...acts.filter((x) => x !== act)].map((x) => activityText(item, x)).filter(Boolean).join(" ") : "";
      // the item's own text can still carry the stock numbers after a token was edited; keep its effects, drop its numbers
      const extra = lead ? desc.replace(/\bextended\b\.?/g, "").split(/(?<=[.!?])\s+/).filter((x) => x.trim() && !/to hit|\bDC\s*\d+|\bHit:|\d+\s*\(\d*d\d+/i.test(x) && !/^[\w' -]+\.$/.test(x.trim())).join(" ").trim() : desc;
      const text = [lead, extra].filter(Boolean).join(" ");
      const entry = { name, desc: text || desc };
      if (actType === "legendary") sb.legendary_actions.push({ ...entry, name: cost > 1 ? `${name} (Costs ${cost} Actions)` : name });
      else if (actType === "bonus") sb.bonus_actions.push(entry);
      else if (actType === "reaction") sb.reactions.push(entry);
      else if (["action", "attack"].includes(actType) || act?.type === "attack") sb.actions.push(entry);
      else if (item.type !== "weapon") sb.traits.push(entry);
    }
    if (legMax && sb.legendary_actions.length) sb.legendary_description = `${sb.name} can take ${legMax} legendary actions, choosing from the options below. Only one legendary action can be used at a time and only at the end of another creature's turn. ${sb.name} regains spent legendary actions at the start of its turn.`;
    for (const k of Object.keys(sb)) if (Array.isArray(sb[k]) && !sb[k].length && k !== "stats") delete sb[k];
    return sb;
  }

  /** Map notes on a scene, in the order they were made (e.g. Abandoned Cave, Stirge Cave, Pterafolk Nest, Pinnacle). */
  const noteLabels = (scene) => [...(scene.notes || [])].map((n) => ({ label: String(n.text || n.label || n.entry?.name || n.page?.name || "").trim(), x: n.x, y: n.y })).filter((n) => n.label);

  /** Tokens standing together (each within `link` px of another in the group), so one floor's monsters stay together. */
  function clusters(scene, docs) {
    const link = scene.grid.size * 5;
    const pts = docs.map((d) => ({ d, x: d.x + ((d.width || 1) * scene.grid.size) / 2, y: d.y + ((d.height || 1) * scene.grid.size) / 2, c: -1 }));
    let n = 0;
    for (const p of pts) {
      if (p.c >= 0) continue;
      p.c = n;
      const stack = [p];
      while (stack.length) { const q = stack.pop(); for (const r of pts) if (r.c < 0 && Math.hypot(r.x - q.x, r.y - q.y) <= link) { r.c = n; stack.push(r); } }
      n++;
    }
    return pts;
  }

  /** Name for a cluster of tokens: their level (when the scene has several), else the map note nearest their middle, else a named region, else null. */
  function clusterName(scene, members) {
    const named = members.map((m) => tokenGroup(scene, m.d, true)).filter(Boolean);
    if (named.length && named.every((x) => x === named[0])) return named[0];
    const cx = members.reduce((t, m) => t + m.x, 0) / members.length, cy = members.reduce((t, m) => t + m.y, 0) / members.length;
    const notes = noteLabels(scene);
    if (notes.length > 1) {
      let best = null, bd = Infinity;
      for (const n of notes) { const d = Math.hypot(n.x - cx, n.y - cy); if (d < bd) { bd = d; best = n; } }
      if (best && bd <= scene.grid.size * 30) return best.label;
    }
    return null;
  }

  /** Which fight a token belongs to: its scene level (when there are several), else the nearest map note, else a named region, else the scene. */
  function tokenGroup(scene, doc, levelsOnly) {
    try {
      const lv = doc.level ?? doc._source?.level;
      const lvDoc = lv && (scene.levels?.size > 1) && (scene.levels?.get?.(lv) || null);
      if (lvDoc?.name) return lvDoc.name;
    } catch (e) { /* no levels */ }
    if (levelsOnly) return null;
    const c = { x: doc.x + ((doc.width || 1) * scene.grid.size) / 2, y: doc.y + ((doc.height || 1) * scene.grid.size) / 2 };
    try {
      const notes = noteLabels(scene);
      if (notes.length > 1) {
        let best = null, bd = Infinity;
        for (const n of notes) { const d = Math.hypot(n.x - c.x, n.y - c.y); if (d < bd) { bd = d; best = n; } }
        if (best && bd <= scene.grid.size * 25) return best.label;
      }
    } catch (e) { /* no notes */ }
    try {
      for (const r of scene.regions || []) {
        if (!r.name || /no spawn/i.test(r.name)) continue;
        const inside = r.testPoint ? r.testPoint({ ...c, elevation: doc.elevation ?? 0 }) : r.object?.testPoint?.(c, doc.elevation ?? 0);
        if (inside) return r.name;
      }
    } catch (e) { /* no regions */ }
    return scene.name;
  }

  async function copyForObsidian() {
    const scene = canvas?.scene;
    if (!scene) { ui.notifications.warn("Open a scene first."); return; }
    const picked = canvas.tokens.controlled.map((t) => t.document);
    const FRIENDLY = CONST.TOKEN_DISPOSITIONS?.FRIENDLY ?? 1;
    const docs = (picked.length ? picked : [...scene.tokens]).filter((d) => d.actor && d.actor.type === "npc" && !d.actor.hasPlayerOwner && (picked.length || d.disposition !== FRIENDLY));
    if (!docs.length) { ui.notifications.warn(picked.length ? "None of the selected tokens are monsters." : "No monster tokens on this scene."); return; }
    const groups = new Map();
    const pts = clusters(scene, docs);
    const nameOf = new Map();
    const byCluster = new Map();
    for (const p of pts) { if (!byCluster.has(p.c)) byCluster.set(p.c, []); byCluster.get(p.c).push(p); }
    let unnamed = 0;
    for (const [c, members] of byCluster) {
      const nm = clusterName(scene, members) || (byCluster.size > 1 ? `Group ${++unnamed}` : scene.name);
      for (const m of members) nameOf.set(m.d, nm);
    }
    for (const d of docs) {
      let sb;
      try { sb = tokenStatblock(d); } catch (e) { console.warn(`${MOD} | couldn't read ${d.name}`, e); continue; }
      const gname = nameOf.get(d) || scene.name;
      if (!groups.has(gname)) groups.set(gname, new Map());
      const g = groups.get(gname);
      const baseName = String(sb.name).replace(/\s+\d+$/, "");
      const sig = JSON.stringify({ ...sb, name: baseName });
      const cur = g.get(sig);
      if (cur) cur.count += 1;
      else g.set(sig, { name: baseName, count: 1, hidden: !!d.hidden, actorName: d.actor.name, statblock: { ...sb, name: baseName } });
    }
    const payload = {
      format: OBS_FORMAT, v: 1, scene: scene.name, made: new Date().toISOString(), selectedOnly: !!picked.length,
      groups: [...groups.entries()].map(([name, g]) => ({ name, creatures: [...g.values()] }))
        .sort((a, b) => { const o = noteLabels(scene).map((n) => n.label); const ia = o.indexOf(a.name), ib = o.indexOf(b.name); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib); }),
    };
    try { await navigator.clipboard.writeText(JSON.stringify(payload, null, 1)); }
    catch (e) { ui.notifications.error(`Couldn't copy to the clipboard: ${e.message || e}`); return; }
    const n = payload.groups.reduce((t, g) => t + g.creatures.reduce((u, c) => u + c.count, 0), 0);
    ui.notifications.info(`Copied ${plural(n, "monster")} from ${scene.name}${payload.groups.length > 1 ? ` in ${plural(payload.groups.length, "group")} (${payload.groups.map((g) => g.name).join(", ")})` : ""}. In Obsidian, run "Paste from Foundry".`);
  }


  /* ------------------------------------------------------------------ Save combat stats */

  const STATS_DIR = "obsidian-combat-stats";

  /** Remember which combat round a roll happened in (runs on whoever makes the roll). */
  function tagRound(doc) {
    try {
      const c = game.combat;
      if (!c?.started) return;
      doc.updateSource({ [`flags.${MOD}.combat`]: { id: c.id, round: c.round, turn: c.turn, scene: c.scene?.name || canvas.scene?.name || "" } });
    } catch (e) { /* never block a chat message */ }
  }

  /** Chat message types dnd5e 6 uses for rolls. */
  const ROLL_TYPES = new Set(["attack", "damage", "healing", "check", "save", "hitDie"]);

  function d20Of(roll) {
    const d = roll?.dice?.find((x) => x.faces === 20);
    const r = d?.results?.find((x) => x.active !== false);
    return r ? r.result : null;
  }

  /** One row per roll message: who, with what, the total, the d20, targets and hit or miss, and the combat round. */
  function statRows() {
    const rows = [];
    for (const m of game.messages.contents) {
      // dnd5e 6 keeps roll details on the message itself (m.type, m.system); dnd5e 5 kept them in flags
      const f = m.flags?.dnd5e || {};
      const sys = ROLL_TYPES.has(m.type) ? m.system || {} : null;
      let type = sys ? m.type : f.roll?.type || (m.rolls?.length ? "other" : null);
      if (sys && m.type === "save" && sys.type === "death") type = "death";
      if (!type || (sys && !m.rolls?.length)) continue;
      const src = sys || f;
      const actor = m.speaker?.actor ? game.actors.get(m.speaker.actor) : null;
      const flavor = String(m.flavor || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
      const byUuid = (u) => { try { return u ? fromUuidSync(u, { strict: false }) : null; } catch (e) { return null; } };
      let item = src.item?.name || byUuid(src.item?.uuid)?.name || byUuid(src.activity?.uuid)?.item?.name || "";
      if (!item && /^(attack|damage|healing)$/.test(type)) item = flavor.match(/^(.+?) - (?:Attack|Damage|Healing) Roll/)?.[1] || "";
      const roll = m.rolls?.[0];
      const total = m.rolls?.reduce((t, r) => t + (Number(r.total) || 0), 0) ?? null;
      const nat = d20Of(roll);
      const crit = !!(roll?.isCritical || (type === "attack" && nat === 20));
      const fumble = !!(roll?.isFumble || (type === "attack" && nat === 1));
      const targets = Array.from(src.targets || []).map((t) => {
        const ac = t.ac == null ? NaN : Number(t.ac);
        const out = { name: t.name, ac: Number.isFinite(ac) ? ac : null };
        if (type === "attack" && out.ac != null) out.hit = crit || (!fumble && total >= out.ac);
        return out;
      });
      const c = m.flags?.[MOD]?.combat || null;
      rows.push({
        id: m.id, t: new Date(m.timestamp).toISOString(), user: m.author?.name || "",
        actor: actor?.name || m.speaker?.alias || "", pc: !!actor?.hasPlayerOwner, type,
        item, activity: src.activity?.type || "", flavor,
        total, nat, adv: roll?.options?.advantageMode ?? null, crit, fumble,
        damageTypes: type === "damage" || type === "healing" ? [...new Set((m.rolls || []).map((r) => r.options?.type).filter(Boolean))] : undefined,
        targets, round: c?.round ?? null, turn: c?.turn ?? null, combat: c?.id ?? null, scene: c?.scene || "",
      });
    }
    return rows;
  }

  /** Save this chat's rolls to Foundry's data folder (obsidian-combat-stats/<world>/), or download them if that fails. */
  async function saveCombatStats({ quiet = false } = {}) {
    if (!game.user.isGM) return false;
    const rows = statRows();
    if (!rows.length) { if (!quiet) ui.notifications.info("No rolls in the chat log to save."); return true; }
    const stamp = new Date().toISOString().replace(/[:]/g, "-").slice(0, 16);
    const payload = { format: "foundry-combat-stats", v: 1, world: game.world.id, worldTitle: game.world.title, made: new Date().toISOString(), rolls: rows };
    const name = `${game.world.id}-${stamp}.json`.toLowerCase(); // Foundry lowercases uploads
    const dir = `${STATS_DIR}/${game.world.id}`;
    const FP = foundry.applications?.apps?.FilePicker?.implementation || globalThis.FilePicker;
    try {
      for (const p of [STATS_DIR, dir]) { try { await FP.createDirectory("data", p); } catch (e) { /* exists */ } }
      const file = new File([JSON.stringify(payload)], name, { type: "application/json" });
      const res = await FP.upload("data", dir, file, {}, { notify: false });
      if (res === false || res?.status === "error") throw new Error(res?.message || "upload refused");
      await updateStatsIndex(FP, { world: game.world.id, title: game.world.title, file: `${dir}/${name}`, made: payload.made, rolls: rows.length });
      ui.notifications.info(`Saved ${plural(rows.length, "roll")} to ${dir}/${name}.`);
      return true;
    } catch (e) {
      console.warn(`${MOD} | couldn't save combat stats to the data folder, downloading instead`, e);
      try {
        foundry.utils.saveDataToFile(JSON.stringify(payload), "application/json", name);
        ui.notifications.info(`Downloaded ${plural(rows.length, "roll")} as ${name}.`);
        return true;
      } catch (e2) { ui.notifications.error(`Couldn't save combat stats: ${e2.message || e2}`); return false; }
    }
  }

  /** obsidian-combat-stats/index.json lists every saved file, so GM PA can find new ones over HTTP. */
  async function updateStatsIndex(FP, entry) {
    let idx = { format: "foundry-combat-stats-index", v: 1, files: [] };
    try {
      const res = await fetch(`${foundry.utils.getRoute(`${STATS_DIR}/index.json`)}?t=${Date.now()}`, { cache: "no-store" });
      if (res.ok) { const j = await res.json(); if (Array.isArray(j.files)) idx = j; }
    } catch (e) { /* first save */ }
    idx.files = idx.files.filter((f) => f.file !== entry.file);
    idx.files.push(entry);
    idx.updated = new Date().toISOString();
    try {
      await FP.upload("data", STATS_DIR, new File([JSON.stringify(idx)], "index.json", { type: "application/json" }), {}, { notify: false });
    } catch (e) { console.warn(`${MOD} | couldn't update ${STATS_DIR}/index.json`, e); }
  }

  /** The chat trash button: offer to save the rolls first. */
  function wrapFlush() {
    const coll = game.messages;
    if (!coll || coll._oepFlush) return;
    const original = coll.flush.bind(coll);
    coll._oepFlush = original;
    coll.flush = async function () {
      if (!game.user.isGM) return original();
      const n = statRows().length;
      if (!n) return original();
      const choice = await foundry.applications.api.DialogV2.wait({
        window: { title: "Clear the chat log", icon: "fa-solid fa-trash" },
        content: `<p>There ${n === 1 ? "is 1 roll" : `are ${n} rolls`} in the chat. Save ${n === 1 ? "it" : "them"} for GM PA's scouting reports before clearing?</p>`,
        buttons: [
          { action: "save", label: "Save, then clear", icon: "fa-solid fa-floppy-disk", default: true },
          { action: "clear", label: "Clear without saving", icon: "fa-solid fa-trash" },
          { action: "cancel", label: "Cancel" },
        ],
        rejectClose: false,
      });
      if (!choice || choice === "cancel") return;
      if (choice === "save" && !(await saveCombatStats({ quiet: true }))) return;
      await ChatMessage.implementation.deleteDocuments([], { deleteAll: true });
      const jump = document.querySelector(".jump-to-bottom");
      if (jump) jump.hidden = true;
    };
  }

  function addTrackerButton(app, html) {
    if (!game.user.isGM) return;
    const root = html instanceof HTMLElement ? html : html[0];
    const nav = root?.querySelector(".combat-tracker-header nav.encounters, .combat-tracker-header");
    if (!nav || nav.querySelector(".oep-paste-btn")) return;
    const row = document.createElement("div");
    row.className = "oep-paste-btn oep-tools";
    const mk = (icon, label, tip, fn) => {
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.tooltip = tip;
      b.innerHTML = `<i class="fa-solid ${icon}" inert></i><span>${label}</span>`;
      b.addEventListener("click", (ev) => { ev.preventDefault(); fn(); });
      row.appendChild(b);
    };
    mk("fa-paste", "Paste", "Paste an encounter from GM PA", pasteDialog);
    mk("fa-list", "Prepped", "Prepped encounters", preppedDialog);
    mk("fa-file-export", "To Obsidian", "Copy this scene's monsters (or the selected tokens) for GM PA in Obsidian", copyForObsidian);
    mk("fa-chart-simple", "Save stats", "Save the chat log's rolls (hits, misses, targets, rounds) for GM PA's scouting reports", () => saveCombatStats());
    nav.appendChild(row);
  }

  /* ------------------------------------------------------------------ boot */

  const hookIds = [];
  function setup() {
    // a reload (developer re-import) replaces the previous copy's hooks
    for (const [name, id] of globalThis.ObsidianEncounterPaste?._hookIds || []) Hooks.off(name, id);
    if (!game.settings.settings.has(`${MOD}.fights`)) registerSettings();
    registerRuntime();
    hookIds.push(["renderCombatTracker", Hooks.on("renderCombatTracker", addTrackerButton)]);
    hookIds.push(["renderCombatTracker", Hooks.on("renderCombatTracker", labelSlots)]);
    hookIds.push(["preCreateChatMessage", Hooks.on("preCreateChatMessage", tagRound)]);
    if (game.user.isGM) wrapFlush();
    document.querySelectorAll(".oep-paste-btn").forEach((b) => b.remove());
    if (ui.combat?.rendered) addTrackerButton(ui.combat, ui.combat.element);
    for (const app of [ui.combat, ...foundry.applications.instances.values()].filter((a) => a instanceof foundry.applications.sidebar.tabs.CombatTracker)) if (app.rendered) labelSlots(app, app.element);
    const mod = game.modules.get(MOD);
    if (mod) mod.api = { open: EncounterWindow.open, paste: pasteDialog, parsePayload, candidatesFor, phaseIndex, getFight };
    globalThis.ObsidianEncounterPaste = { open: EncounterWindow.open, paste: pasteDialog, copyForObsidian, saveCombatStats, prepped: preppedDialog, parsePayload, candidatesFor, phaseIndex, getFight, fights, _hookIds: hookIds, _internal: { statRows, saveCombatStats, updateStatsIndex, wrapFlush, tagRound, copyForObsidian, tokenStatblock, tokenGroup, clusters, clusterName, scatterWalls, noSpawnRegions, inNoSpawn, fireEvent, fireStageEvents, mobHtml, allDown, maybeLoot, scatterGroup, reachableCells, scatterSpots, pickArea, cleanupFight, preppedDialog, launchFight, linkCombat, labelSlots, legendaryBosses, prepareFight, placeGroup, setHidden, startCombat, onRound, onTurn, onHp, writeJournal, spotsAround, saveFight, EncounterWindow } };
  }

  if (globalThis.game?.ready) setup();
  else {
    Hooks.once("init", registerSettings);
    Hooks.once("ready", setup);
  }
})();
