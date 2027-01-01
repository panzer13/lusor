package com.lusor.agent;

import java.util.Random;

final class HumanizedInput {

    private static final Random HUMANIZED_RNG = new Random();

    private HumanizedInput() {}

    static void humanizedTap(float x, float y) {
        int[] size = DisplaySize.current();
        float jx = HumanizedMotion.jitterPoint(x, size[0], HUMANIZED_RNG);
        float jy = HumanizedMotion.jitterPoint(y, size[1], HUMANIZED_RNG);
        runHumanizedGesture(p -> Gesture.tap(p, jx, jy, HumanizedMotion.tapHoldMs(HUMANIZED_RNG)));
    }

    static void humanizedSwipe(float x1, float y1, float x2, float y2, long durationMs) {
        if (durationMs < 0 || durationMs > Gesture.MAX_SWIPE_DURATION_MS) {
            throw new IllegalArgumentException(
                    "duration_ms must be 0-" + Gesture.MAX_SWIPE_DURATION_MS + ", got " + durationMs);
        }
        final long duration = durationMs == 0 ? Gesture.DEFAULT_SWIPE_DURATION_MS : durationMs;
        int[] size = DisplaySize.current();
        float[][] path = HumanizedMotion.swipePath(x1, y1, x2, y2, size[0], size[1], HUMANIZED_RNG);
        runHumanizedGesture(p -> Gesture.swipe(p, path, duration));
    }

    static int humanizedTypeText(String text) {
        return InputInjector.typeTextWithDelays(
                text, false, len -> HumanizedMotion.keyDelaysMs(len, HUMANIZED_RNG));
    }

    static int humanizedTypeSecret(String text) {
        return InputInjector.typeTextWithDelays(
                text, true, len -> HumanizedMotion.keyDelaysMs(len, HUMANIZED_RNG));
    }

    static InputInjector.TypeResult humanizedTypeStrict(String text, boolean secret) {
        if (HumanizedMotion.textTooLongForHumanize(text.length())) {
            throw new IllegalArgumentException(
                    "type: text too long for humanized typing ("
                            + text.length() + " > " + HumanizedMotion.MAX_HUMANIZED_TEXT_CHARS
                            + "); split it or send without humanize");
        }
        return InputInjector.typeStrictWithDelays(
                text, secret, len -> HumanizedMotion.keyDelaysMs(len, HUMANIZED_RNG));
    }

    private static void runHumanizedGesture(InputInjector.GestureBody body) {
        float[] contactBase = HumanizedMotion.contactBase(HUMANIZED_RNG);
        InputInjector.runGesture(() -> HumanizedMotion.contact(contactBase, HUMANIZED_RNG), body);
    }
}
