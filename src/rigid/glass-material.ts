import {
  DEFAULT_MATERIAL,
  MATERIAL_PRESETS,
  materialFromPreset,
} from "@/sim/material";

const [glass] = MATERIAL_PRESETS;

export const GLASS_MATERIAL = materialFromPreset(glass, DEFAULT_MATERIAL);
