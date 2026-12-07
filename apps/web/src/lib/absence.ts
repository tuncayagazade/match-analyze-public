import type { PlayerAvailability } from "@match-analyze/contracts";
import { formatDecimal } from "./format";

export function sortAbsencesForDisplay(absences: PlayerAvailability[]) {
  return [...absences].sort((left, right) => {
    if (right.impactScore !== left.impactScore) {
      return right.impactScore - left.impactScore;
    }
    return left.playerName.localeCompare(right.playerName);
  });
}

export function formatKeyPlayerTier(tier: PlayerAvailability["keyPlayerTier"]) {
  if (tier === "core") {
    return "Core player";
  }
  if (tier === "important") {
    return "Important player";
  }
  if (tier === "rotation") {
    return "Rotation player";
  }
  if (tier === "depth") {
    return "Depth player";
  }
  return null;
}

export function buildAbsenceMeta(absence: PlayerAvailability) {
  const parts = [`${absence.status} / impact ${formatDecimal(absence.impactScore)}`];
  const keyPlayerLabel = formatKeyPlayerTier(absence.keyPlayerTier);
  if (keyPlayerLabel) {
    parts.push(keyPlayerLabel);
  }
  if (absence.starterProbability !== null && absence.starterProbability !== undefined) {
    parts.push(`starter ${formatDecimal(absence.starterProbability)}`);
  }
  if (absence.replacementQuality !== null && absence.replacementQuality !== undefined) {
    parts.push(`replacement ${formatDecimal(absence.replacementQuality)}`);
  }
  if (absence.note) {
    parts.push(absence.note);
  }
  return parts.join(" / ");
}
