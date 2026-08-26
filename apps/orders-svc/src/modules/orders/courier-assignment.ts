import { randomInt } from 'node:crypto';

export interface CourierAssignmentCandidate {
  id: number;
  userId: number;
  isFavorite?: boolean;
}

export type CourierAssignmentCounts = ReadonlyMap<number, number>;

type RandomIndex = (upperBound: number) => number;

export const selectLeastLoadedCourier = (
  candidates: CourierAssignmentCandidate[],
  assignmentCounts: CourierAssignmentCounts,
  randomIndex: RandomIndex = randomInt,
): CourierAssignmentCandidate | null => {
  const uniqueCandidates = Array.from(
    new Map(candidates.map(candidate => [candidate.id, candidate])).values(),
  );

  if (uniqueCandidates.length === 0) {
    return null;
  }

  const favoriteCandidates = uniqueCandidates.filter(candidate => candidate.isFavorite === true);
  const eligibleCandidates =
    favoriteCandidates.length > 0 ? favoriteCandidates : uniqueCandidates;

  const minimumAssignments = Math.min(
    ...eligibleCandidates.map(candidate => assignmentCounts.get(candidate.id) ?? 0),
  );
  const leastLoaded = eligibleCandidates.filter(
    candidate => (assignmentCounts.get(candidate.id) ?? 0) === minimumAssignments,
  );

  if (leastLoaded.length === 1) {
    return leastLoaded[0] ?? null;
  }

  return leastLoaded[randomIndex(leastLoaded.length)] ?? null;
};
