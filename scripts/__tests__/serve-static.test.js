/**
 * @jest-environment node
 */
const { createDynamicRouteRegex } = require('../serve-static');

describe('createDynamicRouteRegex', () => {
  it('matches an ID with and without a trailing slash', () => {
    const re = createDynamicRouteRegex('/looks', '/edit');
    expect(re.test('/looks/abc123/edit')).toBe(true);
    expect(re.test('/looks/abc123/edit/')).toBe(true);
  });

  it('matches a route with no suffix, with and without a trailing slash', () => {
    const re = createDynamicRouteRegex('/cue-lists');
    expect(re.test('/cue-lists/abc-1')).toBe(true);
    expect(re.test('/cue-lists/abc-1/')).toBe(true);
  });

  it('still rejects other paths', () => {
    const re = createDynamicRouteRegex('/looks', '/edit');
    expect(re.test('/looks/abc/edit//')).toBe(false);
    expect(re.test('/looks/abc/edit/more')).toBe(false);
    expect(re.test('/looks//edit')).toBe(false);
    expect(re.test('/looks/abc')).toBe(false);
  });
});
