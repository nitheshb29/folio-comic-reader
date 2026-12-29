import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSwipeDirection, resolveTapAction } from '../src/gestures/math.ts';

test('swipe direction reverses for RTL, but vertical motion never turns pages', () => {
  for (const rtl of [false, true]) {
    assert.equal(resolveSwipeDirection(-120, 3, 0, rtl), rtl ? 'previous' : 'next');
    assert.equal(resolveSwipeDirection(120, 3, 0, rtl), rtl ? 'next' : 'previous');
    assert.equal(resolveSwipeDirection(50, 130, 1, rtl), null);
  }
});

test('edge taps follow reading direction and never turn a zoomed page', () => {
  for (const rtl of [false, true]) {
    assert.equal(resolveTapAction(10, 390, 1, rtl), rtl ? 'next' : 'previous');
    assert.equal(resolveTapAction(380, 390, 1, rtl), rtl ? 'previous' : 'next');
    assert.equal(resolveTapAction(195, 390, 1, rtl), 'toggle');
    assert.equal(resolveTapAction(380, 390, 2, rtl), 'toggle');
  }
});
