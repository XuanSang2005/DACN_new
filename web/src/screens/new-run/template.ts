// The template a user can download: a small, valid input that shows every field once, and null and [] for what is not given.
// It is about a library that lends books, the neutral example of the project (CONTRIBUTING.md), not a case of cases/.

const NOT_GIVEN = { group: null, details: null };

export const TEMPLATE = {
  schema_version: '1.0.0',
  title: 'Library that lends books',
  context: 'A public library lends its books to members. In scope: borrowing, returning and renewing a book. Out of scope: buying books.',
  actors: ['Member', 'Librarian'],
  functional_requirements: [
    {
      id: 'FR-001', title: 'Borrow a book', text: 'A member borrows a book copy that is not on loan.', priority: 'must',
      acceptance_criteria: ['A copy on loan cannot be borrowed again.', 'The loan records the member, the copy and the due date.'],
      group: 'Loans',
      details: { trigger: 'The member shows the copy at the desk.', data: 'Member, book copy, loan', business_rules: 'A member has at most five loans at a time.', exceptions: null },
    },
    { id: 'FR-002', title: 'Renew a loan', text: 'A member renews a loan before its due date.', priority: null, acceptance_criteria: [], ...NOT_GIVEN },
  ],
  non_functional_requirements: [
    { id: 'NFR-001', title: null, text: '95 percent of the searches in the catalogue answer within 2 seconds.', priority: 'should', acceptance_criteria: [], ...NOT_GIVEN },
  ],
  constraints: [
    { id: 'CON-001', title: null, text: 'Personal data of members stays on the servers of the library.', priority: 'must', acceptance_criteria: [], ...NOT_GIVEN },
  ],
  design_preferences: { metric_priorities: ['response_time_p95', 'sustainable_throughput', 'cpu_utilisation', 'scaling_gain'] },
  operating_conditions: {
    critical_scenarios: 'Borrowing and returning on a Saturday morning.', expected_load: null, peak_load: '40 loans an hour',
    data_volume: null, growth: null, resource_budget: null,
  },
  project_details: { scope_exclusions: 'Buying books', external_systems: null, data_context: null },
};
