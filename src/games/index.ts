import type { GameDef } from './api.ts';
import { pulseAuction } from './pulse.ts';
import { bloomClash } from './bloom.ts';
import { faultLine } from './fault.ts';
import { runeDuel } from './rune.ts';

export const GAME_LIST: GameDef[] = [pulseAuction, bloomClash, faultLine, runeDuel];
export const GAMES: Record<string, GameDef> = Object.fromEntries(GAME_LIST.map((g) => [g.id, g]));
