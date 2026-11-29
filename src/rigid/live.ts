import { DEFAULT_FLOOR_MATERIAL } from "@/sim/floor-material";
import {
  crackEnergy as crackEnergyOf,
  type LiveMaterials,
  liveMaterials,
} from "@/sim/material";

import { GLASS_MATERIAL } from "./glass-material";

export const live = (
  crackEnergy = crackEnergyOf(GLASS_MATERIAL),
  patch: Partial<LiveMaterials> = {},
): LiveMaterials => ({
  ...liveMaterials({ floor: DEFAULT_FLOOR_MATERIAL, object: GLASS_MATERIAL }),
  crackEnergy,
  ...patch,
});
