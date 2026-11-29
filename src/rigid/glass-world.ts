import { DEFAULT_FLOOR_MATERIAL } from "@/sim/floor-material";
import type { WorldMaterials } from "@/sim/material";

import { DEFAULT_ENVIRONMENT, type EnvironmentSettings } from "./environment";
import { GLASS_MATERIAL } from "./glass-material";
import type { ObjectShape } from "./object-shape";
import {
  DEFAULT_OBJECT_SIZE,
  fitObjectSize,
  type ObjectSize,
} from "./object-size";
import { RigidWorld } from "./world";

export class GlassWorld extends RigidWorld {
  constructor(
    environment: EnvironmentSettings = DEFAULT_ENVIRONMENT,
    objectSize: ObjectSize = fitObjectSize(DEFAULT_OBJECT_SIZE, environment),
    objectShape: ObjectShape = "rectangle",
    materials: WorldMaterials = {
      floor: DEFAULT_FLOOR_MATERIAL,
      object: GLASS_MATERIAL,
    },
  ) {
    super(environment, objectSize, objectShape, materials);
  }
}
