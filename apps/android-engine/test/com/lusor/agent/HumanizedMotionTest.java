package com.lusor.agent;

import java.util.Random;

/**
 * Pure-JVM tests for {@link HumanizedMotion}.
 */
public final class HumanizedMotionTest {

    private static int passed = 0;

    public static void main(String[] args) {
        testClampAndTapJitterAndHold();
        testSwipePathShortAndLong();
        testEaseInOutCubic();
        testContactBounds();
        testKeyDelaysAndMaxLength();
        System.out.println("HumanizedMotionTest: ALL " + passed + " tests passed");
    }

    private static void pass(String name) {
        passed++;
        System.out.println("  PASS " + name);
    }

    private static void assertTrue(boolean cond, String msg) {
        if (!cond) throw new AssertionError("Assertion failed: " + msg);
    }

    private static void assertEquals(Object expected, Object actual, String msg) {
        if (expected == null ? actual != null : !expected.equals(actual)) {
            throw new AssertionError(msg + " (expected=" + expected + ", actual=" + actual + ")");
        }
    }

    private static void testClampAndTapJitterAndHold() {
        assertEquals(0f, HumanizedMotion.clamp(-5f, 1080), "clamp negative");
        assertEquals(1079f, HumanizedMotion.clamp(1200f, 1080), "clamp over max");
        assertEquals(540f, HumanizedMotion.clamp(540f, 1080), "clamp in range");
        assertEquals(5000f, HumanizedMotion.clamp(5000f, 0), "clamp unknown size");

        Random r = new Random(42L);
        boolean sawJitter = false;
        for (int i = 0; i < 200; i++) {
            long hold = HumanizedMotion.tapHoldMs(r);
            assertTrue(hold >= HumanizedMotion.TAP_HOLD_MIN_MS && hold < HumanizedMotion.TAP_HOLD_MAX_MS,
                    "tapHoldMs in [45, 110): " + hold);
            float jx = HumanizedMotion.jitterPoint(540f, 1080, r);
            assertTrue(Math.abs(jx - 540f) <= HumanizedMotion.TAP_JITTER_PX + 1e-4f, "jitter within range: " + jx);
            if (Math.abs(jx - 540f) > 1e-4f) sawJitter = true;

            float edgeLow = HumanizedMotion.jitterPoint(0f, 1080, r);
            assertTrue(edgeLow >= 0f && edgeLow <= HumanizedMotion.TAP_JITTER_PX + 1e-4f, "edge low clamped");
            float edgeHigh = HumanizedMotion.jitterPoint(1079f, 1080, r);
            assertTrue(edgeHigh <= 1079f && edgeHigh >= 1079f - HumanizedMotion.TAP_JITTER_PX - 1e-4f,
                    "edge high clamped");
        }
        assertTrue(sawJitter, "jitterPoint varies from exact center");
        pass("testClampAndTapJitterAndHold");
    }

    private static void testSwipePathShortAndLong() {
        Random r = new Random(123L);
        float[][] longPath = HumanizedMotion.swipePath(540f, 1800f, 540f, 400f, 1080, 2400, r);
        assertEquals(HumanizedMotion.SWIPE_POINTS, longPath.length, "long swipe point count");
        assertEquals(540f, longPath[0][0], "start x");
        assertEquals(1800f, longPath[0][1], "start y");
        assertEquals(540f, longPath[longPath.length - 1][0], "end x");
        assertEquals(400f, longPath[longPath.length - 1][1], "end y");

        float maxLateral = 0f;
        for (float[] pt : longPath) {
            assertTrue(pt[0] >= 0f && pt[0] <= 1079f, "x clamped: " + pt[0]);
            assertTrue(pt[1] >= 0f && pt[1] <= 2399f, "y clamped: " + pt[1]);
            maxLateral = Math.max(maxLateral, Math.abs(pt[0] - 540f));
        }
        assertTrue(maxLateral > 1f, "curved swipe deviates laterally from straight line: " + maxLateral);

        float[][] shortPath = HumanizedMotion.swipePath(100f, 100f, 150f, 120f, 1080, 2400, r);
        assertEquals(HumanizedMotion.SWIPE_SHORT_POINTS, shortPath.length, "short swipe point count");
        assertEquals(100f, shortPath[0][0], "short start x");
        assertEquals(150f, shortPath[shortPath.length - 1][0], "short end x");

        float[][] edgePath = HumanizedMotion.swipePath(-10f, 10f, 2000f, 3000f, 1080, 2400, r);
        assertEquals(0f, edgePath[0][0], "clamped negative start x");
        assertEquals(1079f, edgePath[edgePath.length - 1][0], "clamped overflow end x");
        assertEquals(2399f, edgePath[edgePath.length - 1][1], "clamped overflow end y");
        pass("testSwipePathShortAndLong");
    }

    private static void testEaseInOutCubic() {
        assertEquals(0.0, HumanizedMotion.easeInOutCubic(0.0), "ease(0)");
        assertEquals(0.5, HumanizedMotion.easeInOutCubic(0.5), "ease(0.5)");
        assertEquals(1.0, HumanizedMotion.easeInOutCubic(1.0), "ease(1)");
        double prev = -1.0;
        for (int i = 0; i <= 20; i++) {
            double v = HumanizedMotion.easeInOutCubic(i / 20.0);
            assertTrue(v >= prev, "ease monotonic at step " + i);
            prev = v;
        }
        pass("testEaseInOutCubic");
    }

    private static void testContactBounds() {
        Random r = new Random(99L);
        for (int i = 0; i < 100; i++) {
            float[] base = HumanizedMotion.contactBase(r);
            assertTrue(base[0] >= HumanizedMotion.PRESSURE_MIN && base[0] <= HumanizedMotion.PRESSURE_MAX,
                    "contactBase pressure in range");
            assertTrue(base[1] >= HumanizedMotion.TOUCH_MAJOR_MIN_PX && base[1] <= HumanizedMotion.TOUCH_MAJOR_MAX_PX,
                    "contactBase major in range");
            float[] c = HumanizedMotion.contact(base, r);
            assertEquals(3, c.length, "contact tuple length");
            assertTrue(c[0] >= 0.05f && c[0] <= 1f, "contact pressure clamped");
            assertTrue(c[1] > 0f, "contact major positive");
            assertTrue(Math.abs(c[2] - c[1] * HumanizedMotion.TOUCH_MINOR_RATIO) < 1e-4f,
                    "contact minor ratio");
        }
        pass("testContactBounds");
    }

    private static void testKeyDelaysAndMaxLength() {
        assertEquals(750, HumanizedMotion.MAX_HUMANIZED_TEXT_CHARS, "max humanized text chars");
        assertTrue(!HumanizedMotion.textTooLongForHumanize(750), "750 allowed");
        assertTrue(HumanizedMotion.textTooLongForHumanize(751), "751 rejected");

        Random r = new Random(7L);
        assertEquals(0, HumanizedMotion.keyDelaysMs(0, r).length, "0 chars -> empty");
        long[] single = HumanizedMotion.keyDelaysMs(1, r);
        assertEquals(1, single.length, "1 char -> length 1");
        assertEquals(0L, single[0], "1 char -> delay 0");

        for (int len : new int[]{10, 80, 300, HumanizedMotion.MAX_HUMANIZED_TEXT_CHARS}) {
            long[] delays = HumanizedMotion.keyDelaysMs(len, r);
            assertEquals(len, delays.length, "delays length for " + len);
            assertEquals(0L, delays[0], "first char delay 0 for " + len);
            long sum = 0;
            for (int i = 1; i < len; i++) {
                assertTrue(delays[i] >= HumanizedMotion.KEY_DELAY_FLOOR_MS,
                        "delay >= floor for len=" + len + " i=" + i + ": " + delays[i]);
                sum += delays[i];
            }
            assertTrue(sum <= HumanizedMotion.TYPE_BUDGET_MS,
                    "total delay within budget for len=" + len + ": " + sum);
        }

        boolean threw = false;
        try {
            HumanizedMotion.keyDelaysMs(HumanizedMotion.MAX_HUMANIZED_TEXT_CHARS + 1, r);
        } catch (IllegalArgumentException expected) {
            threw = expected.getMessage() != null && expected.getMessage().contains("humanized");
        }
        assertTrue(threw, "over-limit keyDelaysMs throws IllegalArgumentException");
        pass("testKeyDelaysAndMaxLength");
    }
}
