# Hot

Party games for phones in one room. One Android phone hosts: it starts its own Wi-Fi hotspot and serves the games.
Everyone else joins from their phone's browser by scanning two codes. No accounts, no internet, nothing saved.

## Play

1. Install `Hot.apk` on an Android phone (it is on the [`apk` branch](../../tree/apk)). Android asks to allow installs from your browser or files app the first time.
2. Open Hot, type your name and tap **Create room**. Allow **Nearby devices** if Android asks.
3. Friends open their **Camera** app (iPhone or Android) and scan the first code to join the Wi-Fi, then the second code to open Hot in their browser.
4. Pick a game and tap **Play**, or tap **Party mix** for five in a row with a podium at the end.

If the hotspot cannot start, Hot still runs: put everyone on the same Wi-Fi as the host phone (or turn on the phone's own hotspot in Settings) and scan the game code.

## The games

| Game | Players | What it is |
| --- | --- | --- |
| Pulse Auction | 3–8 | Hold to bid. Holding burns your heat. Last thumb down wins. |
| Bloom Clash | 2–6 | Plant secret seeds. Everything blooms at once. Sun beats Leaf beats Rain beats Sun. |
| Fault Line | 2–6 | Secretly step and crack tiles on a shrinking island. Last one standing wins. |
| Rune Duel | 2–8 | Draw runes to attack. Trace the mirrored spell to block. Knockout bracket. |
| Beat Thieves | 3–6 | Move on the beat to paint the floor. Land on a rival to steal their streak. |
| Chord Hunt | 3–8 | Every phone plays one note. Slide together until the room sounds the chord. |
| Lantern Hunt | 2–6 | Your lantern lets you see fireflies, and lets everyone see you. |
| Puppet Swap | 4–8 | You steer someone else's runner in secret. Someone else steers yours. |
| Whisper Map | 4–8 | One teammate sees the maze. Everyone else sees fog and the arrows they drop. |
| Spark Chain | 3–8 | Phones edge to edge. Flick the spark through your gate onto the next phone. (phones side by side) |
| Edge Pinball | 2–4 | Phones side by side make one table. Your phone holds your flippers and your drain. (phones side by side) |
| Mosaic Rush | 2–6 | One picture, scattered over every phone. Slide tiles across the edges to fix it. (phones side by side) |

## Build

Needs Node 22. The APK is built by GitHub Actions on every push to `main` (`.github/workflows/build-apk.yml`).

```
npm ci
npm run typecheck
npm test          # every game played to the end by bots
npm run build     # web game into dist/
node scripts/run.mjs tools/preview.ts lantern 4 2,10,30   # bot preview screenshots in /tmp/preview
```

The debug APK is signed with a throwaway key made inside the GitHub build. No keys or passwords are in this repository.

See [CREDITS.md](CREDITS.md) for the font and libraries.
