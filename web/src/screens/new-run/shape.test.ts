import { describe, expect, it } from 'vitest';
import { Priority, Requirement, RequirementDetails, SystemInput } from '../../../../src/contracts/input';
import { DETAILS, PRIORITIES, RECORD_FIELDS, TOP_FIELDS } from './shape';

const sorted = (names: readonly string[]) => [...names].sort();

describe('the fields the form and the messages know', () => {
  it('are those of the contract', () => {
    expect(sorted(TOP_FIELDS)).toEqual(sorted(Object.keys(SystemInput.shape)));
    expect(sorted(RECORD_FIELDS)).toEqual(sorted(Object.keys(Requirement.shape)));
    expect(DETAILS).toEqual(Object.keys(RequirementDetails.shape));
    expect(PRIORITIES).toEqual(Priority.options);
  });
});
