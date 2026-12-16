// The rules of this sample app. They belong to the app, not to the core: another app would have its own.

/** Up to this amount the money moves at once. Above it, someone else has to approve (maker-checker). */
export const APPROVAL_ABOVE = 500_000 // ₱5,000.00
export const START_BALANCE = 1_000_000 // ₱10,000.00

export const needsApproval = (amountMinor) => amountMinor > APPROVAL_ABOVE

/** Roles come from the signed-in person's `roles` claim, which the core fills from their role assignments. */
export function isApprover(roles, allowed) {
  return roles.some((role) => allowed.includes(role))
}

/** Who may decide a waiting transfer: an approver who is not the sender. */
export function canDecide({ roles, sub }, transfer, allowed) {
  return isApprover(roles, allowed) && transfer.sender !== sub
}

/** What the other device shows while it asks "Is this you?": plain words, no links. The core cleans them again. */
export const sendSummary = (amountMinor, recipientName, format) => `Send ${format(amountMinor)} to ${recipientName}`
export const approveSummary = (amountMinor, senderName, recipientName, format) => `Approve ${format(amountMinor)} from ${senderName} to ${recipientName}`
