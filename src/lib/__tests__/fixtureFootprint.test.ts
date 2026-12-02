import { findCurrentMode, FixtureModeOption } from '../fixtureFootprint';

const basic: FixtureModeOption = { id: 'basic', name: 'Basic', channelCount: 4 };
const extended: FixtureModeOption = { id: 'extended', name: 'Extended', channelCount: 12 };

describe('findCurrentMode', () => {
  describe('matching by name', () => {
    it('returns the mode with exactly the same name', () => {
      expect(findCurrentMode([basic, extended], { modeName: 'Extended', channelCount: 12 })).toBe(extended);
    });

    it('returns undefined when no mode has that name', () => {
      expect(findCurrentMode([basic, extended], { modeName: 'Gone', channelCount: 4 })).toBeUndefined();
      expect(findCurrentMode([], { modeName: 'Basic', channelCount: 4 })).toBeUndefined();
    });

    it('is case-sensitive', () => {
      expect(findCurrentMode([basic], { modeName: 'basic', channelCount: 4 })).toBeUndefined();
    });

    it.each([null, undefined, ''])('returns undefined when modeName is %p', (modeName) => {
      expect(findCurrentMode([basic], { modeName, channelCount: 4 })).toBeUndefined();
    });

    it('matches a named mode even when the channel count is unknown', () => {
      expect(findCurrentMode([basic], { modeName: 'Basic' })).toBe(basic);
    });
  });

  describe('modes sharing a name', () => {
    const basic4: FixtureModeOption = { id: 'basic-4', name: 'Basic', channelCount: 4 };
    const basic8: FixtureModeOption = { id: 'basic-8', name: 'Basic', channelCount: 8 };

    it("prefers the one with the fixture's channel count", () => {
      expect(findCurrentMode([basic4, basic8], { modeName: 'Basic', channelCount: 8 })).toBe(basic8);
    });

    it('returns the first one when no channel count matches', () => {
      expect(findCurrentMode([basic4, basic8], { modeName: 'Basic', channelCount: 6 })).toBe(basic4);
    });
  });

  describe('the backend\'s "no mode" name', () => {
    const defaultMode: FixtureModeOption = { id: 'default-8', name: 'default', channelCount: 8 };

    it('does not match a mode with another channel count', () => {
      expect(findCurrentMode([defaultMode], { modeName: 'default', channelCount: 20 })).toBeUndefined();
    });

    it('matches a mode with the same channel count', () => {
      expect(findCurrentMode([defaultMode], { modeName: 'default', channelCount: 8 })).toBe(defaultMode);
    });
  });
});
