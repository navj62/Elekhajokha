// lib/import/ui/messages.ts
//
// What the owner reads when a request fails. Rule (owner decision, Phase 5):
// when the server sends its own message, that text is shown as it is. The map
// below covers only codes the server sends with a generic body (or none), the
// client's own checks, and the fallback. Every text is also listed in
// docs/import-ui-texts.md.

import type { ApiFailure } from "./api";

/** Codes the server sends without an owner-facing message, plus client-side codes. */
export const LOCAL_MESSAGES: Readonly<Record<string, string>> = {
  // Client side
  NETWORK: "No connection. Check the internet and try again.",
  CLIENT_FILE_TOO_LARGE: "The file is larger than 4 MB.",
  CLIENT_FILE_TYPE: "Only .xlsx and .csv files can be imported.",
  ROW_GONE: "This row changed after the last update and is no longer here.",
  // Access (guard)
  UNAUTHORIZED: "You are signed out. Sign in again.",
  NO_ACCOUNT: "Your account is not set up yet. Reload the page.",
  ACCOUNT_SUSPENDED: "Your account is suspended.",
  SUBSCRIPTION_REQUIRED: "Importing needs an active subscription.",
  NOT_FOUND: "This import was not found. It may have been discarded.",
  SERVER_ERROR: "Something went wrong on our side. Try again.",
  // Requests
  VALIDATION: "Something in this change is not valid. Check it and try again.",
  INVALID_JSON: "Something in this change is not valid. Check it and try again.",
  INVALID_FORM: "The file could not be sent. Choose it again.",
  NO_FILE: "Choose a file first.",
  // State
  CONFLICT: "This import was changed somewhere else. The latest version is shown.",
  NOT_OPEN: "This import can no longer be changed.",
  NOT_IN_REVIEW: "This import can no longer be changed.",
  NOT_COMMITTING: "This import is not being imported right now.",
  NOT_FAILED: "This import did not stop, so there is nothing to resume.",
  NOT_UNDOABLE: "This import cannot be undone in its current state.",
  COMMIT_IN_PROGRESS: "Another import of your shop is being imported right now. Wait for it to finish.",
  NOTHING_TO_IMPORT: "Nothing is left to import: every row is excluded.",
  // Mapping
  UNKNOWN_COLUMN: "A chosen column is not in this file. Choose again.",
  NAME_REQUIRED: "Choose the column with the customer's name.",
  // Answers and rows
  UNKNOWN_CUSTOMER: "That customer was not found in your shop. Choose again.",
  ROW_NOT_FOUND: "This row changed after the last update and is no longer here.",
  FIELD_NOT_ON_ROW: "This value cannot be changed on this row.",
  NO_SUCH_QUESTION: "This question was already answered or no longer applies.",
  NOT_A_CANDIDATE: "This item can only go into one of the pledges listed.",
  LAST_ITEM: "This is the pledge's only item. Exclude the pledge instead.",
  // The server sends its own text for this one; kept here in case a reply loses it.
  UNKNOWN_ITEM_TYPE: "That item type is not in the list any more. Choose again.",
};

export const FALLBACK_MESSAGE = "Something went wrong. Try again.";

/** The text to show for a failed request. */
export function messageFor(failure: Pick<ApiFailure, "code" | "message" | "status">): string {
  if (failure.message) return failure.message;
  const local = LOCAL_MESSAGES[failure.code];
  if (local) return local;
  if (failure.status >= 500) return LOCAL_MESSAGES.SERVER_ERROR;
  return FALLBACK_MESSAGE;
}
