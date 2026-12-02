import {
  findCurrentMode,
  findNextAvailableChannel,
  findOverlappingFixture,
  FixtureModeOption,
  patchedFootprint,
  PatchedFixture,
} from '../fixtureFootprint';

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

let nextFixtureId = 1;
const patched = (startChannel: number, channelCount: number, universe = 1): PatchedFixture => {
  const id = `fx-${nextFixtureId++}`;
  return { id, name: id, universe, startChannel, channelCount };
};

describe('patchedFootprint', () => {
  it("returns the fixture's channel count", () => {
    expect(patchedFootprint({ channelCount: 8 })).toBe(8);
  });

  it.each([0, null, undefined])('returns 1 when channelCount is %p', (channelCount) => {
    expect(patchedFootprint({ channelCount })).toBe(1);
  });
});

describe('findOverlappingFixture', () => {
  // Uses universe 1, channels 10-17.
  const fixture = patched(10, 8);

  it.each([
    { title: 'ends just before the fixture', universe: 1, start: 9, channelCount: 1, expected: null },
    { title: "reaches the fixture's first channel", universe: 1, start: 9, channelCount: 2, expected: fixture },
    { title: "starts on the fixture's last channel", universe: 1, start: 17, channelCount: 1, expected: fixture },
    { title: 'starts just after the fixture', universe: 1, start: 18, channelCount: 1, expected: null },
    { title: 'is in another universe', universe: 2, start: 10, channelCount: 1, expected: null },
  ])('a range that $title', ({ universe, start, channelCount, expected }) => {
    expect(findOverlappingFixture([fixture], universe, start, channelCount)).toBe(expected);
  });
});

describe('findNextAvailableChannel', () => {
  it('returns 1 in an empty universe', () => {
    expect(findNextAvailableChannel([], 1, 4)).toBe(1);
  });

  it('uses the space before the first fixture only when the whole range fits', () => {
    const fixtures = [patched(10, 8)];
    expect(findNextAvailableChannel(fixtures, 1, 9)).toBe(1);
    expect(findNextAvailableChannel(fixtures, 1, 10)).toBe(18);
  });

  it('skips past a long fixture that has a short one patched inside it', () => {
    expect(findNextAvailableChannel([patched(1, 20), patched(5, 4)], 1, 4)).toBe(21);
  });

  it('uses a gap between fixtures only when the whole range fits', () => {
    const fixtures = [patched(1, 8), patched(13, 8)];
    expect(findNextAvailableChannel(fixtures, 1, 4)).toBe(9);
    expect(findNextAvailableChannel(fixtures, 1, 5)).toBe(21);
  });

  it('accepts fixtures in any order and leaves the list as it was', () => {
    const fixtures = [patched(13, 8), patched(1, 8)];
    const before = [...fixtures];
    expect(findNextAvailableChannel(fixtures, 1, 5)).toBe(21);
    expect(fixtures).toEqual(before);
  });

  it('returns -1 when the range would go past channel 512', () => {
    expect(findNextAvailableChannel([patched(1, 510)], 1, 4)).toBe(-1);
    expect(findNextAvailableChannel([], 1, 513)).toBe(-1);
  });

  it('uses the last channels of a universe when they just fit', () => {
    expect(findNextAvailableChannel([patched(1, 508)], 1, 4)).toBe(509);
    expect(findNextAvailableChannel([], 1, 512)).toBe(1);
  });

  it('ignores fixtures in other universes', () => {
    expect(findNextAvailableChannel([patched(1, 512)], 2, 4)).toBe(1);
  });
});
