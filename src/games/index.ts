import type { GameDef } from './api.ts';
import { pulseAuction } from './pulse.ts';
import { bloomClash } from './bloom.ts';
import { faultLine } from './fault.ts';
import { runeDuel } from './rune.ts';
import { beatThieves } from './beat.ts';
import { chordHunt } from './chord.ts';
import { lanternHunt } from './lantern.ts';
import { puppetSwap } from './puppet.ts';
import { whisperMap } from './whisper.ts';
import { sparkChain } from './spark.ts';
import { edgePinball } from './pinball.ts';
import { mosaicRush } from './mosaic.ts';
import { huddleHop } from './huddle.ts';

export const GAME_LIST: GameDef[] = [pulseAuction, bloomClash, faultLine, runeDuel, beatThieves, chordHunt, lanternHunt, puppetSwap, whisperMap, sparkChain, edgePinball, mosaicRush, huddleHop];
export const GAMES: Record<string, GameDef> = Object.fromEntries(GAME_LIST.map((g) => [g.id, g]));
