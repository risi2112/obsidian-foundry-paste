# Obsidian Encounter Paste

Sets up fights planned in the Encounter Sheet plugin for Obsidian.

1. In Obsidian, click **Copy for Foundry** on a combat plan or a random-encounter row.
2. In Foundry's combat tracker, click **Paste encounter** and paste.
3. The module finds each monster (world actors first, then your DDB Importer monsters, preferring the 2014 version whose HP matches the statblock) and makes copies in **Actors > Encounters > <fight name>** with your HP/AC overrides and swapped spells.
4. In the Encounter window (minimize it while you set up the map): click **Place**, then click the map. Or scatter a mob: the circle button drops them at random inside a circle that follows your mouse (scroll to resize); the door button spreads them at random through the room you click. Scattering stops at walls and at every door (open or closed), never puts a token across a wall line, and skips any Region named **No spawn**, which you can draw over furniture that's only painted on the map (barrels, tables, vats). Toggle **Hidden/Visible** per group. **Place everything like last time** reuses positions from this scene.
5. **Start combat** adds the placed monsters (and player tokens on the scene), a **Lair** entry on 20 if a monster has lair actions, and rolls monster initiative. Begin it from the tracker.

During the fight, GMs get whispers for: each planned monster's turn (stage, turn, legendary/lair picks, tactics), stage changes as HP drops (stages only move forward), regeneration with **Regenerate** / **Blocked** buttons, monsters arriving on their round (with **Reveal**), and timed events. Events marked **Show players** post a countdown line to chat.

**Prepped encounters** (next to Paste encounter) lists your fights with their monsters, table and where they're placed. Click one to jump to its scene and open its window. The broom (or **Clean up** in the window) deletes a fight's tokens, combat, actor copies, folder and battle plan page after asking.

A combat started from the tracker's own buttons links itself to the fight whose tokens are in it. Nik's DnD5e Tweaks legendary slots get a whisper with uses left and planned picks, and a hover label.

The battle plan is in **Journal > Encounters**.

Settings: prefer 2014 monsters; add player tokens to the combat.

## More

- **Timed events** can fire on a round or when a monster reaches a stage of its battle plan, and can **bring in** a group (placed hidden, with a Reveal button when it fires).
- **Session prep:** in Obsidian, right-click a folder (or note) > **Copy combat plans for Foundry**. One paste sets up every fight and opens Prepped encounters.
- **Loot:** when every monster in the fight is down (or the combat ends) you get the loot list with **Share with players**. It's also in the encounter window and the battle plan page.
- **Mob helper:** on a mob's turn you get the DMG mob attack rule worked out against each player's AC.

## Copy for Obsidian (the other way)

**Copy for Obsidian** in the combat tracker copies the monsters on the current scene (or only the tokens you've selected) for GM PA in Obsidian, where **Paste from Foundry** turns them into combat plans.

- Each token's own stats are read, so tokens you edited on the scene (HP, AC, attacks, saves) come across as edited. Identical tokens are counted together.
- Monsters standing together (within 5 squares of each other) form one fight. Each fight is named by the scene's level when it has several, otherwise by the map note nearest the group's middle (Firefinger's Abandoned Cave, Stirge Cave, Pterafolk Nest and Pinnacle). Friendly tokens are left out unless you select them.
- In Obsidian, any monster whose stats differ from your bestiary is saved as a homebrew statblock named "Monster (Scene)", and each fight gets its own combat plan.

## Install

Manifest URL: `https://github.com/risi2112/obsidian-foundry-paste/releases/latest/download/module.json`

## Releasing

Bump `version` (and the `download` URL) in module.json and push to main. The Release workflow publishes `v<version>` with module.json and module.zip.

## Save combat stats

The combat tracker's **Save stats** button saves every roll in the chat log (who rolled, with what, the total and the d20, advantage, crits, the targets with hit or miss, and the combat round) as a JSON file in Foundry's data folder, under `obsidian-combat-stats/<world>/`. If the data folder can't be written to, the file downloads instead. Each save also updates `obsidian-combat-stats/index.json`, the list of saved files, which GM PA's Update scouting reads over HTTP to pick up new sessions. (Tested on AWA: the save and the index both work.)

Clicking the chat log's trash button asks first: **Save, then clear**, **Clear without saving** or **Cancel**. The round is recorded on each roll as it's made, so rolls made before updating to 1.7.0 have no round.
