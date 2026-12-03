// Foes' bodies drawn as one, for the fight with nothing drawn: none is (models/crowd.ts's swap joins no foe to a
// crowd), so nothing is left unplaced and there is nothing to walk.
import type * as Real from '../../../../entities/models/bodyAsOne';

export const BODY_AS_ONE: typeof Real.BODY_AS_ONE = { on: 0, unplaced: 0 };
export const FAR_FOES: typeof Real.FAR_FOES = { on: 0 };
export const drawAsOne: typeof Real.drawAsOne = () => false;
export const farAsOne: typeof Real.farAsOne = () => undefined;
export const placeUnplaced: typeof Real.placeUnplaced = () => undefined;
export const slotPieces: typeof Real.slotPieces = () => [];
export const eachAsOne: typeof Real.eachAsOne = () => undefined;
export const holderAsOne: typeof Real.holderAsOne = () => null;
export const drawnAsOne: typeof Real.drawnAsOne = () => false;
export const meshesAsOne: typeof Real.meshesAsOne = () => [];
export const leaveAsOne: typeof Real.leaveAsOne = () => undefined;
export const markBodyShadowsDirty: typeof Real.markBodyShadowsDirty = () => undefined;
export const bodyShadowGen: typeof Real.bodyShadowGen = () => 0;
export const asOneSwarmData: typeof Real.asOneSwarmData = () => null;
export const shadowOnlyMaterial = (() => null) as unknown as typeof Real.shadowOnlyMaterial;
export type { AsOne } from '../../../../entities/models/bodyAsOne';
