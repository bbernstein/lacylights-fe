import { openPage, reloadPage } from '@/lib/page-load';

// Other tests replace these two functions. Here they run for real.

describe('page-load', () => {
  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
    window.history.replaceState({}, '', '/');
  });

  it('reloadPage loads the page again', () => {
    reloadPage();

    // jsdom cannot load pages. It reports the attempt instead.
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(String(consoleError.mock.calls[0][0])).toContain('Not implemented: navigation');
  });

  it('openPage opens the other page in place of this one', () => {
    const historyLength = window.history.length;
    openPage('#other'); // the only kind of link that jsdom can open

    expect(window.location.hash).toBe('#other');
    expect(window.history.length).toBe(historyLength);
    expect(consoleError).not.toHaveBeenCalled();
  });
});
