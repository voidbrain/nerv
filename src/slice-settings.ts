import type { KeptSettings } from './model-view.ts';

/** F-121-T12: the designer's settings as keys of Bambu Studio's process preset; they go over the profile's own. */
export const processKeys = ({ walls, infill, supports, supportType }: KeptSettings): Record<string, string> => ({
  ...(walls !== undefined ? { wall_loops: String(walls) } : {}),
  ...(infill !== undefined ? { sparse_infill_density: `${infill}%` } : {}),
  ...(supports !== undefined ? { enable_support: supports ? '1' : '0' } : {}),
  ...(supports && supportType ? { support_type: supportType } : {}),
});
