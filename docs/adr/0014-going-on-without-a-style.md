# ADR 0014: The architect can go on without a style

Status: Accepted · Date: 2026-12-26

## Context

Stage 4.6 ends in a decision: approve one bundle, or reject the result. When no source rates the characteristics of the quanta, the result is `INCOMPATIBLE` and has no bundle, so rejecting was the only decision left. `clinic` gets there as soon as it has two quanta: its architectural characteristics are data integrity and security, which no source rates for the distributed styles. With one quantum the styles all but tie (0.506 against 0.500).

Stage 4.7 does not need a style: it leaves its style checks out and an approval there is provisional. But the track kept asking for a 4.6 decision, and a rejection recorded after 4.7 was computed made 4.7 and 4.8 out of date, although nothing they use had changed.

## Decision

1. A third decision, `HUMAN_NO_STYLE`: the architect goes on without a style. It names no bundle and needs no comment. The screen offers it when there is no bundle, or no clear winner among them.
2. The track shows 4.6 as done, with "no style".
3. The input digest of 4.7 counts every reason for having no approved style as the same input. Going on without one, or rejecting one, after 4.7 was computed leaves 4.7 and what was decided on it current. Approving a style, or withdrawing an approval, still makes it out of date.

## Consequences

- 4.7 stays provisional without a style, as before: this decision is not an approval.
- The knowledge gap stays. 5 of the 12 qualities of step 6 (auditability, data integrity, interoperability, privacy, other) have no source for any style; rating them is separate work on `knowledge/style-selection/`.
