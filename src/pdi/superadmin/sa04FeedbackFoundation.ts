/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 03 (WORKFLOW 4.3)
 * Contrats partagés & validation stricte de gestion des retours utilisateurs :
 * - Strictement aligné sur `public.feedback` (MIG-02 / MIG-06)
 * - Zéro dépendance serveur, zéro secret, zéro fallback fictif
 * ============================================================================
 */

export const SA04_FEEDBACK_CATEGORIES = [
  "feature_request",
  "bug_report",
  "general_feedback",
  "satisfaction",
] as const;

export type Sa04FeedbackCategory = (typeof SA04_FEEDBACK_CATEGORIES)[number];

export const SA04_FEEDBACK_STATUSES = [
  "new",
  "reviewed",
  "in_progress",
  "resolved",
] as const;

export type Sa04FeedbackStatus = (typeof SA04_FEEDBACK_STATUSES)[number];

export const SA04_FEEDBACK_MAX_USER_NAME_LENGTH = 100 as const;
export const SA04_FEEDBACK_MAX_TITLE_LENGTH = 200 as const;
export const SA04_FEEDBACK_MAX_MESSAGE_LENGTH = 4000 as const;
export const SA04_FEEDBACK_MAX_ADMIN_NOTES_LENGTH = 2000 as const;
export const SA04_FEEDBACK_MIN_RATING = 1 as const;
export const SA04_FEEDBACK_MAX_RATING = 5 as const;

export const SA04_FEEDBACK_ALLOWED_STATUS_TRANSITIONS: Readonly<
  Record<Sa04FeedbackStatus, readonly Sa04FeedbackStatus[]>
> = {
  new: ["reviewed", "in_progress", "resolved"],
  reviewed: ["in_progress", "resolved", "new"],
  in_progress: ["reviewed", "resolved", "new"],
  resolved: ["reviewed", "in_progress"],
};

export const SA04_FEEDBACK_FORBIDDEN_ACTOR_OVERRIDE_FIELDS = [
  "actorUserId",
  "actor_user_id",
  "actorEmail",
  "actor_email",
  "actorId",
  "actor_id",
  "updatedBy",
  "updated_by",
] as const;

export const SA04_FEEDBACK_IMMUTABLE_CLIENT_FIELDS = [
  "id",
  "userId",
  "user_id",
  "userEmail",
  "user_email",
  "userName",
  "user_name",
  "category",
  "rating",
  "title",
  "message",
  "createdAt",
  "created_at",
  "updatedAt",
  "updated_at",
] as const;

export function isValidSa04FeedbackCategory(
  value: unknown
): value is Sa04FeedbackCategory {
  return (
    typeof value === "string" &&
    (SA04_FEEDBACK_CATEGORIES as readonly string[]).includes(value)
  );
}

export function isValidSa04FeedbackStatus(
  value: unknown
): value is Sa04FeedbackStatus {
  return (
    typeof value === "string" &&
    (SA04_FEEDBACK_STATUSES as readonly string[]).includes(value)
  );
}

export function isValidSa04FeedbackRating(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= SA04_FEEDBACK_MIN_RATING &&
    value <= SA04_FEEDBACK_MAX_RATING
  );
}

export function getAllowedFeedbackStatusTransitions(
  currentStatus: string
): readonly Sa04FeedbackStatus[] {
  if (!isValidSa04FeedbackStatus(currentStatus)) {
    return [];
  }
  return SA04_FEEDBACK_ALLOWED_STATUS_TRANSITIONS[currentStatus];
}

export function isAllowedFeedbackStatusTransition(
  currentStatus: string,
  nextStatus: string
): boolean {
  if (
    !isValidSa04FeedbackStatus(currentStatus) ||
    !isValidSa04FeedbackStatus(nextStatus)
  ) {
    return false;
  }
  if (currentStatus === nextStatus) {
    return false;
  }
  return SA04_FEEDBACK_ALLOWED_STATUS_TRANSITIONS[currentStatus].includes(
    nextStatus
  );
}
