export const debrisMode = (search: string): "gpu" | "rapier" =>
  new URLSearchParams(search).get("debris") === "rapier" ? "rapier" : "gpu";
