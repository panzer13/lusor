package com.lusor.agent;

import android.os.Looper;
import android.os.Process;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.PrintStream;
import java.io.PrintWriter;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.regex.Pattern;

/**
 * Local-only CLI, stdin runner, and resident local-socket daemon for the standalone Android engine.
 *
 * Drives {@link UiCapture} (through {@link UiAutomationSource}) and {@link InputInjector}
 * directly over {@code adb} and {@code app_process} with no network sockets, no cloud URLs,
 * no credentials, and no free-form shell execution.
 */
public final class LocalMain {

    private static final int MAX_STDIN_LINE_CHARS = 64 * 1024;
    private static final int MAX_TYPE_CHARS = 4_096;
    private static final Pattern STRICT_DECIMAL = Pattern.compile("^[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?$");
    private static final Pattern STRICT_INT = Pattern.compile("^[+-]?\\d+$");

    private static final String USAGE =
            "usage: LocalMain [--help|-h|help] | ping | display | clock | capture | "
            + "tap [--humanize] <x> <y> [hold_ms] | "
            + "swipe [--humanize] <x1> <y1> <x2> <y2> [duration_ms] | "
            + "swipe-catch <x1> <y1> <x2> <y2> [duration_ms [after_ms [hold_ms [back_px]]]] | "
            + "held-drag <x1> <y1> <x2> <y2> [duration_ms [hold_ms]] | "
            + "key <code|back|home|recents|enter|del> | type [--humanize] <text> | clear | serve-stdin | "
            + "(serve|--serve) [--socket <name>|--stdio] [--idle-secs <N>] [--client-timeout-ms <N>]";

    private LocalMain() {}

    static final class ParsedCli {
        final String op;
        final Map<String, Object> req;
        final boolean serveStdin;
        final boolean showHelp;
        final LocalDaemon.Config daemonConfig;

        ParsedCli(String op, Map<String, Object> req, boolean serveStdin, boolean showHelp) {
            this(op, req, serveStdin, showHelp, null);
        }

        ParsedCli(String op, Map<String, Object> req, boolean serveStdin, boolean showHelp,
                LocalDaemon.Config daemonConfig) {
            this.op = op;
            this.req = req;
            this.serveStdin = serveStdin;
            this.showHelp = showHelp;
            this.daemonConfig = daemonConfig;
        }
    }

    public static void main(String[] args) {
        ParsedCli cli;
        try {
            cli = parseCliArgs(args);
        } catch (IllegalArgumentException e) {
            printError(e.getMessage());
            System.exit(2);
            return;
        }

        if (cli.showHelp) {
            System.out.println(USAGE);
            System.out.flush();
            System.exit(0);
            return;
        }

        try {
            Looper.prepareMainLooper();
        } catch (Throwable ignored) {
        }

        UiAutomationSource source = new UiAutomationSource(true);
        UiCapture ui = new UiCapture(source);
        ui.setBeforeWindowsRead(source::ensureInteractiveWindows);
        int exitCode = 0;
        try {
            if (cli.daemonConfig != null) {
                serveDaemon(ui, cli.daemonConfig);
            } else if (cli.serveStdin) {
                serveStdin(ui);
            } else {
                JSONObject reply = dispatchJson(ui, cli.op, cli.req);
                System.out.println(reply.toString());
                System.out.flush();
                if (!reply.optBoolean("ok", false)) exitCode = 1;
            }
        } catch (IllegalArgumentException e) {
            printError(e.getMessage());
            exitCode = 2;
        } catch (JSONException e) {
            printError("invalid JSON request");
            exitCode = 2;
        } catch (Throwable t) {
            printError(t.getClass().getSimpleName() + ": " + t.getMessage());
            exitCode = 1;
        } finally {
            try {
                ui.disconnect();
            } catch (Throwable ignored) {
            }
        }
        System.exit(exitCode);
    }

    private static void serveDaemon(UiCapture ui, LocalDaemon.Config config) throws Exception {
        AndroidDaemonBackend backend = new AndroidDaemonBackend(ui);
        LocalDaemon daemon = new LocalDaemon(config, backend);
        if (config.stdio) {
            BufferedReader reader = new BufferedReader(
                    new InputStreamReader(System.in, StandardCharsets.UTF_8));
            PrintWriter out = new PrintWriter(
                    new OutputStreamWriter(System.out, StandardCharsets.UTF_8), false);
            daemon.serveStdio(reader, out);
            return;
        }
        try (AndroidLocalListener listener = new AndroidLocalListener(config.socketName)) {
            PrintWriter readyOut = new PrintWriter(
                    new OutputStreamWriter(System.out, StandardCharsets.UTF_8), false);
            daemon.serve(listener, readyOut);
        }
    }

    private static void serveStdin(UiCapture ui) throws Exception {
        BufferedReader reader = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        serveStdin(reader, System.out, ui);
    }

    static void serveStdin(BufferedReader reader, PrintStream out, UiCapture ui) throws Exception {
        while (true) {
            DaemonJson.LineResult lr = DaemonJson.readBoundedLine(reader, MAX_STDIN_LINE_CHARS);
            if (lr.eof) return;
            if (lr.tooLong) {
                out.println(error("request line exceeds maximum length of "
                        + MAX_STDIN_LINE_CHARS + " characters").toString());
                out.flush();
                continue;
            }
            if (lr.line.indexOf('\r') >= 0) {
                out.println(error("invalid JSON request").toString());
                out.flush();
                continue;
            }
            if (DaemonJson.isBlankJsonWhitespace(lr.line)) continue;
            JSONObject reply;
            boolean quit = false;
            try {
                Map<String, Object> req = parseStrictJsonObject(lr.line);
                Object rawOp = req.get("op");
                if (!(rawOp instanceof String)) {
                    throw new IllegalArgumentException("request requires string 'op'");
                }
                String op = ((String) rawOp).trim().toLowerCase(Locale.ROOT);
                if (op.isEmpty()) {
                    throw new IllegalArgumentException("request requires non-empty 'op'");
                }
                if ("quit".equals(op) || "exit".equals(op)) {
                    reply = ok("quit");
                    quit = true;
                } else {
                    reply = dispatchJson(ui, op, req);
                }
            } catch (DaemonJson.InvalidJsonException | JSONException e) {
                reply = error("invalid JSON request");
            } catch (IllegalArgumentException e) {
                reply = error(e.getMessage());
            } catch (Throwable t) {
                reply = error(t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName());
            }
            out.println(reply.toString());
            out.flush();
            if (quit) return;
        }
    }

    static Map<String, Object> parseStrictJsonObject(String input) throws DaemonJson.InvalidJsonException {
        return DaemonJson.parseStrictObject(input);
    }

    static ParsedCli parseCliArgs(String[] args) {
        if (args == null || args.length == 0) {
            throw new IllegalArgumentException(USAGE);
        }
        String rawCmd = args[0];
        if ("--help".equals(rawCmd) || "-h".equals(rawCmd) || "help".equalsIgnoreCase(rawCmd)) {
            if (args.length != 1) {
                throw new IllegalArgumentException(USAGE);
            }
            return new ParsedCli("help", null, false, true);
        }

        if ("--serve".equals(rawCmd) || "serve".equalsIgnoreCase(rawCmd)) {
            return new ParsedCli("serve", null, false, false, parseServeFlags(args));
        }

        String cmd = rawCmd.toLowerCase(Locale.ROOT);
        Map<String, Object> req = new LinkedHashMap<>();
        switch (cmd) {
            case "serve-stdin":
                if (args.length != 1) {
                    throw new IllegalArgumentException("usage: serve-stdin");
                }
                return new ParsedCli("serve-stdin", null, true, false);
            case "ping":
            case "display":
            case "clock":
            case "capture":
            case "clear":
                if (args.length != 1) {
                    throw new IllegalArgumentException("usage: " + cmd);
                }
                return new ParsedCli(cmd, req, false, false);
            case "tap": {
                CliHumanizeArgs parsed = stripHumanizeFlag(args);
                String[] pos = parsed.positional;
                if (pos.length < 2 || pos.length > 3) {
                    throw new IllegalArgumentException("usage: tap [--humanize] <x> <y> [hold_ms]");
                }
                req.put("x", parseCliNonNegativeDouble("x", pos[0]));
                req.put("y", parseCliNonNegativeDouble("y", pos[1]));
                if (pos.length == 3) {
                    long holdMs = parseCliExactLong("hold_ms", pos[2],
                            TapGesture.MIN_HOLD_MS, TapGesture.MAX_HOLD_MS);
                    if (parsed.humanize) {
                        throw new IllegalArgumentException(
                                "tap: humanize cannot be combined with count > 1 or hold_ms");
                    }
                    req.put("hold_ms", holdMs);
                }
                if (parsed.humanize) {
                    req.put("humanize", true);
                }
                return new ParsedCli("tap", req, false, false);
            }
            case "swipe": {
                CliHumanizeArgs parsed = stripHumanizeFlag(args);
                String[] pos = parsed.positional;
                if (pos.length < 4 || pos.length > 5) {
                    throw new IllegalArgumentException(
                            "usage: swipe [--humanize] <x1> <y1> <x2> <y2> [duration_ms]");
                }
                req.put("x1", parseCliNonNegativeDouble("x1", pos[0]));
                req.put("y1", parseCliNonNegativeDouble("y1", pos[1]));
                req.put("x2", parseCliNonNegativeDouble("x2", pos[2]));
                req.put("y2", parseCliNonNegativeDouble("y2", pos[3]));
                if (pos.length == 5) {
                    req.put("duration_ms", parseCliExactLong("duration_ms", pos[4],
                            1, Gesture.MAX_SWIPE_DURATION_MS));
                }
                if (parsed.humanize) {
                    req.put("humanize", true);
                }
                return new ParsedCli("swipe", req, false, false);
            }
            case "swipe-catch":
            case "swipe_catch":
                if (args.length < 5 || args.length > 9) {
                    throw new IllegalArgumentException(
                            "usage: swipe-catch <x1> <y1> <x2> <y2> [duration_ms [after_ms [hold_ms [back_px]]]]");
                }
                req.put("x1", parseCliNonNegativeDouble("x1", args[1]));
                req.put("y1", parseCliNonNegativeDouble("y1", args[2]));
                req.put("x2", parseCliNonNegativeDouble("x2", args[3]));
                req.put("y2", parseCliNonNegativeDouble("y2", args[4]));
                if (args.length >= 6) {
                    req.put("duration_ms", parseCliExactLong("duration_ms", args[5],
                            1, SwipeCatch.MAX_DURATION_MS));
                }
                if (args.length >= 7) {
                    req.put("catch_after_ms", parseCliNonNegativeDouble("catch_after_ms", args[6]));
                }
                if (args.length >= 8) {
                    req.put("catch_hold_ms", parseCliNonNegativeDouble("catch_hold_ms", args[7]));
                }
                if (args.length >= 9) {
                    req.put("catch_back_px", parseCliNonNegativeDouble("catch_back_px", args[8]));
                }
                return new ParsedCli("swipe_catch", req, false, false);
            case "held-drag":
            case "held_drag":
                if (args.length < 5 || args.length > 7) {
                    throw new IllegalArgumentException(
                            "usage: held-drag <x1> <y1> <x2> <y2> [duration_ms [hold_ms]]");
                }
                req.put("x1", parseCliNonNegativeDouble("x1", args[1]));
                req.put("y1", parseCliNonNegativeDouble("y1", args[2]));
                req.put("x2", parseCliNonNegativeDouble("x2", args[3]));
                req.put("y2", parseCliNonNegativeDouble("y2", args[4]));
                if (args.length >= 6) {
                    req.put("duration_ms", parseCliExactLong("duration_ms", args[5],
                            1, HeldDrag.MAX_DURATION_MS));
                }
                if (args.length >= 7) {
                    req.put("hold_ms", parseCliNonNegativeDouble("hold_ms", args[6]));
                }
                return new ParsedCli("held_drag", req, false, false);
            case "key":
                if (args.length != 2) {
                    throw new IllegalArgumentException("usage: key <code|back|home|recents|enter|del>");
                }
                req.put("key", args[1]);
                LocalDaemon.parseKeyCode(req);
                return new ParsedCli("key", req, false, false);
            case "type": {
                CliHumanizeArgs parsed = stripHumanizeFlag(args);
                String[] pos = parsed.positional;
                if (pos.length != 1) {
                    throw new IllegalArgumentException("usage: type [--humanize] <text>");
                }
                String text = pos[0];
                if (text.length() > MAX_TYPE_CHARS) {
                    throw new IllegalArgumentException(
                            "type text exceeds maximum length of " + MAX_TYPE_CHARS + " characters");
                }
                if (parsed.humanize && HumanizedMotion.textTooLongForHumanize(text.length())) {
                    throw new IllegalArgumentException(
                            "type: text too long for humanized typing ("
                                    + text.length() + " > " + HumanizedMotion.MAX_HUMANIZED_TEXT_CHARS
                                    + "); split it or send without humanize");
                }
                req.put("text", text);
                if (parsed.humanize) {
                    req.put("humanize", true);
                }
                return new ParsedCli("type", req, false, false);
            }
            default:
                throw new IllegalArgumentException(
                        "unknown command: " + LocalDaemon.shortToken(cmd) + " (" + USAGE + ")");
        }
    }

    private static final class CliHumanizeArgs {
        final String[] positional;
        final boolean humanize;

        CliHumanizeArgs(String[] positional, boolean humanize) {
            this.positional = positional;
            this.humanize = humanize;
        }
    }

    private static CliHumanizeArgs stripHumanizeFlag(String[] args) {
        boolean humanize = false;
        java.util.List<String> pos = new java.util.ArrayList<>(args.length - 1);
        for (int i = 1; i < args.length; i++) {
            if ("--humanize".equals(args[i])) {
                if (humanize) {
                    throw new IllegalArgumentException("duplicate flag '--humanize'");
                }
                humanize = true;
            } else {
                pos.add(args[i]);
            }
        }
        return new CliHumanizeArgs(pos.toArray(new String[0]), humanize);
    }

    private static LocalDaemon.Config parseServeFlags(String[] args) {
        String socketName = LocalDaemon.DEFAULT_SOCKET_NAME;
        boolean sawSocket = false;
        boolean stdio = false;
        int idleSecs = LocalDaemon.DEFAULT_IDLE_SECS;
        boolean sawIdle = false;
        int clientTimeoutMs = LocalDaemon.DEFAULT_CLIENT_TIMEOUT_MS;
        boolean sawTimeout = false;

        int i = 1;
        while (i < args.length) {
            String arg = args[i];
            if ("--stdio".equals(arg)) {
                if (stdio) {
                    throw new IllegalArgumentException("duplicate flag '--stdio'");
                }
                stdio = true;
                i++;
            } else if ("--socket".equals(arg)) {
                if (sawSocket) {
                    throw new IllegalArgumentException("duplicate flag '--socket'");
                }
                if (i + 1 >= args.length) {
                    throw new IllegalArgumentException("flag '--socket' requires a value");
                }
                socketName = args[i + 1];
                LocalDaemon.validateSocketName(socketName);
                sawSocket = true;
                i += 2;
            } else if (arg.startsWith("--socket=")) {
                if (sawSocket) {
                    throw new IllegalArgumentException("duplicate flag '--socket'");
                }
                socketName = arg.substring("--socket=".length());
                LocalDaemon.validateSocketName(socketName);
                sawSocket = true;
                i++;
            } else if ("--idle-secs".equals(arg)) {
                if (sawIdle) {
                    throw new IllegalArgumentException("duplicate flag '--idle-secs'");
                }
                if (i + 1 >= args.length) {
                    throw new IllegalArgumentException("flag '--idle-secs' requires an integer value");
                }
                idleSecs = (int) parseCliExactLong("--idle-secs", args[i + 1], 0, LocalDaemon.MAX_IDLE_SECS);
                sawIdle = true;
                i += 2;
            } else if (arg.startsWith("--idle-secs=")) {
                if (sawIdle) {
                    throw new IllegalArgumentException("duplicate flag '--idle-secs'");
                }
                idleSecs = (int) parseCliExactLong(
                        "--idle-secs", arg.substring("--idle-secs=".length()), 0, LocalDaemon.MAX_IDLE_SECS);
                sawIdle = true;
                i++;
            } else if ("--client-timeout-ms".equals(arg)) {
                if (sawTimeout) {
                    throw new IllegalArgumentException("duplicate flag '--client-timeout-ms'");
                }
                if (i + 1 >= args.length) {
                    throw new IllegalArgumentException("flag '--client-timeout-ms' requires an integer value");
                }
                clientTimeoutMs = (int) parseCliExactLong(
                        "--client-timeout-ms",
                        args[i + 1],
                        LocalDaemon.MIN_CLIENT_TIMEOUT_MS,
                        LocalDaemon.MAX_CLIENT_TIMEOUT_MS);
                sawTimeout = true;
                i += 2;
            } else if (arg.startsWith("--client-timeout-ms=")) {
                if (sawTimeout) {
                    throw new IllegalArgumentException("duplicate flag '--client-timeout-ms'");
                }
                clientTimeoutMs = (int) parseCliExactLong(
                        "--client-timeout-ms",
                        arg.substring("--client-timeout-ms=".length()),
                        LocalDaemon.MIN_CLIENT_TIMEOUT_MS,
                        LocalDaemon.MAX_CLIENT_TIMEOUT_MS);
                sawTimeout = true;
                i++;
            } else {
                throw new IllegalArgumentException(
                        "unknown serve flag: " + LocalDaemon.shortToken(arg));
            }
        }

        if (stdio && sawSocket) {
            throw new IllegalArgumentException("cannot combine '--stdio' with '--socket'");
        }
        return new LocalDaemon.Config(socketName, stdio, idleSecs, clientTimeoutMs);
    }

    static JSONObject dispatchJson(UiCapture ui, String op, Map<String, Object> req) throws Exception {
        switch (op) {
            case "ping": {
                int[] size = DisplaySize.current();
                JSONObject resp = ok("ping");
                resp.put("mode", "local");
                resp.put("pid", Process.myPid());
                resp.put("uid", Process.myUid());
                if (size[0] > 0 && size[1] > 0) {
                    JSONObject display = new JSONObject();
                    display.put("width", size[0]);
                    display.put("height", size[1]);
                    resp.put("display", display);
                } else {
                    resp.put("display", JSONObject.NULL);
                }
                return resp;
            }
            case "display": {
                int[] size = DisplaySize.current();
                if (size[0] <= 0 || size[1] <= 0) {
                    return error("display", "display dimensions unavailable");
                }
                JSONObject resp = ok("display");
                resp.put("width", size[0]);
                resp.put("height", size[1]);
                return resp;
            }
            case "clock": {
                DeviceClock c = DeviceClock.of(System.currentTimeMillis(), TimeZone.getDefault());
                JSONObject resp = ok("clock");
                resp.put("epoch_ms", c.epochMs);
                resp.put("local", c.local);
                resp.put("tz", c.tz);
                resp.put("utc_offset_minutes", c.utcOffsetMinutes);
                return resp;
            }
            case "capture": {
                UiCapture.Opts opts = parseCaptureOpts(req);
                JSONObject capture = ui.capture(opts);
                JSONObject resp = ok("capture");
                resp.put("capture", capture);
                return resp;
            }
            case "tap": {
                float x = LocalDaemon.requireCoordinate(req, "x");
                float y = LocalDaemon.requireCoordinate(req, "y");
                Long count = LocalDaemon.optExactLong(req, "count", 1, TapGesture.MAX_COUNT);
                Long intervalMs = LocalDaemon.optExactLong(req, "interval_ms",
                        TapGesture.MIN_INTERVAL_MS, TapGesture.MAX_INTERVAL_MS);
                Long holdMs = LocalDaemon.optExactLong(req, "hold_ms",
                        TapGesture.MIN_HOLD_MS, TapGesture.MAX_HOLD_MS);
                boolean humanize = LocalDaemon.optStrictBoolean(req, "humanize", false);
                if (humanize && ((count != null && count > 1) || holdMs != null)) {
                    throw new IllegalArgumentException(
                            "tap: humanize cannot be combined with count > 1 or hold_ms");
                }
                if (humanize) {
                    HumanizedInput.humanizedTap(x, y);
                    JSONObject resp = ok("tap");
                    resp.put("x", x);
                    resp.put("y", y);
                    resp.put("humanize", true);
                    return resp;
                }
                if (count != null || intervalMs != null || holdMs != null) {
                    TapGesture gesture = TapGesture.of(
                            count == null ? null : count.doubleValue(),
                            intervalMs == null ? null : intervalMs.doubleValue(),
                            holdMs == null ? null : holdMs.doubleValue());
                    int tapped = InputInjector.tap(x, y, gesture, () -> true);
                    JSONObject resp = ok("tap");
                    resp.put("x", x);
                    resp.put("y", y);
                    resp.put("count", tapped);
                    if (gesture.holdMs > 0) resp.put("hold_ms", gesture.holdMs);
                    return resp;
                }
                InputInjector.tap(x, y);
                JSONObject resp = ok("tap");
                resp.put("x", x);
                resp.put("y", y);
                return resp;
            }
            case "swipe": {
                float x1 = LocalDaemon.requireCoordinate(req, "x1");
                float y1 = LocalDaemon.requireCoordinate(req, "y1");
                float x2 = LocalDaemon.requireCoordinate(req, "x2");
                float y2 = LocalDaemon.requireCoordinate(req, "y2");
                Long suppliedDuration = LocalDaemon.optExactLong(
                        req, "duration_ms", 1, Gesture.MAX_SWIPE_DURATION_MS);
                long durationMs = suppliedDuration != null ? suppliedDuration : Gesture.DEFAULT_SWIPE_DURATION_MS;
                boolean humanize = LocalDaemon.optStrictBoolean(req, "humanize", false);
                if (humanize) {
                    HumanizedInput.humanizedSwipe(x1, y1, x2, y2, durationMs);
                } else {
                    InputInjector.swipe(x1, y1, x2, y2, durationMs);
                }
                JSONObject resp = ok("swipe");
                resp.put("duration_ms", durationMs);
                if (humanize) resp.put("humanize", true);
                return resp;
            }
            case "swipe-catch":
            case "swipe_catch": {
                float x1 = LocalDaemon.requireCoordinate(req, "x1");
                float y1 = LocalDaemon.requireCoordinate(req, "y1");
                float x2 = LocalDaemon.requireCoordinate(req, "x2");
                float y2 = LocalDaemon.requireCoordinate(req, "y2");
                Long suppliedDuration = LocalDaemon.optExactLong(
                        req, "duration_ms", 1, SwipeCatch.MAX_DURATION_MS);
                long durationMs = suppliedDuration != null ? suppliedDuration : SwipeCatch.DEFAULT_DURATION_MS;
                Double afterOpt = LocalDaemon.optNonNegativeFiniteDouble(req, "catch_after_ms");
                Double holdOpt = LocalDaemon.optNonNegativeFiniteDouble(req, "catch_hold_ms");
                Double backOpt = LocalDaemon.optNonNegativeFiniteDouble(req, "catch_back_px");
                double afterMs = afterOpt != null ? afterOpt : Double.NaN;
                double holdMs = holdOpt != null ? holdOpt : Double.NaN;
                double backPx = backOpt != null ? backOpt : Double.NaN;
                CatchGuard.Screen screen = AndroidDaemonBackend.catchScreen(ui);
                SwipeCatch.Result r = InputInjector.swipeCatch(
                        x1, y1, x2, y2, durationMs, afterMs, holdMs, backPx, screen);
                JSONObject resp = ok("swipe_catch");
                resp.put("lift_ms", r.plan.liftMs);
                resp.put("catch_gap_ms", r.catchGapMs);
                resp.put("late_ms", r.lateMs);
                resp.put("catch_moved_px", r.plan.catchMovedPx);
                resp.put("skip_reason", r.plan.skipReason == null ? JSONObject.NULL : r.plan.skipReason);
                return resp;
            }
            case "held-drag":
            case "held_drag": {
                float x1 = LocalDaemon.requireCoordinate(req, "x1");
                float y1 = LocalDaemon.requireCoordinate(req, "y1");
                float x2 = LocalDaemon.requireCoordinate(req, "x2");
                float y2 = LocalDaemon.requireCoordinate(req, "y2");
                Long suppliedDuration = LocalDaemon.optExactLong(
                        req, "duration_ms", 1, HeldDrag.MAX_DURATION_MS);
                long durationMs = suppliedDuration != null ? suppliedDuration : HeldDrag.DEFAULT_DURATION_MS;
                Double holdOpt = LocalDaemon.optNonNegativeFiniteDouble(req, "hold_ms");
                double holdMs = holdOpt != null ? holdOpt : HeldDrag.HOLD_MIN_MS;
                HeldDrag.Result r = InputInjector.heldDrag(x1, y1, x2, y2, durationMs, holdMs);
                JSONObject resp = ok("held_drag");
                resp.put("lift_ms", r.plan.liftMs);
                resp.put("hold_ms", r.plan.holdMs);
                resp.put("late_ms", r.lateMs);
                return resp;
            }
            case "key": {
                int code = LocalDaemon.parseKeyCode(req);
                InputInjector.key(code);
                JSONObject resp = ok("key");
                resp.put("key_code", code);
                return resp;
            }
            case "type": {
                if (!req.containsKey("text")) {
                    throw new IllegalArgumentException("type requires string 'text'");
                }
                Object rawText = req.get("text");
                if (!(rawText instanceof String)) {
                    throw new IllegalArgumentException("parameter 'text' must be a string");
                }
                String text = (String) rawText;
                if (text.length() > MAX_TYPE_CHARS) {
                    throw new IllegalArgumentException(
                            "type text exceeds maximum length of " + MAX_TYPE_CHARS + " characters");
                }
                boolean secret = LocalDaemon.optStrictBoolean(req, "secret", false);
                boolean humanize = LocalDaemon.optStrictBoolean(req, "humanize", false);
                if (humanize && HumanizedMotion.textTooLongForHumanize(text.length())) {
                    throw new IllegalArgumentException(
                            "type: text too long for humanized typing ("
                                    + text.length() + " > " + HumanizedMotion.MAX_HUMANIZED_TEXT_CHARS
                                    + "); split it or send without humanize");
                }
                InputInjector.TypeResult result = humanize
                        ? HumanizedInput.humanizedTypeStrict(text, secret)
                        : InputInjector.typeStrict(text, secret);
                if (!result.ok()) {
                    JSONObject resp = error("type", result.injected > 0
                            ? "partial text delivery"
                            : "input injection failed");
                    resp.put("injected", result.injected);
                    resp.put("expected", result.expected);
                    return resp;
                }
                JSONObject resp = ok("type");
                resp.put("injected", result.injected);
                resp.put("expected", result.expected);
                if (humanize) resp.put("humanize", true);
                return resp;
            }
            case "clear": {
                InputInjector.clearFocused();
                return ok("clear");
            }
            default:
                throw new IllegalArgumentException("unknown op: " + LocalDaemon.shortToken(op));
        }
    }

    @SuppressWarnings("unchecked")
    private static UiCapture.Opts parseCaptureOpts(Map<String, Object> req) {
        if (!req.containsKey("opts")) {
            return new UiCapture.Opts();
        }
        Object raw = req.get("opts");
        if (!(raw instanceof Map<?, ?>)) {
            throw new IllegalArgumentException("parameter 'opts' must be an object");
        }
        Map<String, Object> json = (Map<String, Object>) raw;
        UiCapture.Opts o = new UiCapture.Opts();
        Long minSize = LocalDaemon.optExactLong(json, "min_size_px", 0, Integer.MAX_VALUE);
        if (minSize != null) o.minSizePx = minSize.intValue();
        o.includeInvisible = LocalDaemon.optStrictBoolean(json, "include_invisible", false);
        o.includeOffscreen = LocalDaemon.optStrictBoolean(json, "include_offscreen", false);
        o.offscreenRows = LocalDaemon.optStrictBoolean(json, "offscreen_rows", true);
        o.imeWindow = LocalDaemon.optStrictBoolean(json, "ime_window", true);
        o.srText = LocalDaemon.optStrictBoolean(json, "sr_text", false);
        o.includeKeyboard = LocalDaemon.optStrictBoolean(json, "include_keyboard", true);
        Long maxDepth = LocalDaemon.optExactLong(json, "max_depth", 0, Integer.MAX_VALUE);
        if (maxDepth != null) o.maxDepth = maxDepth.intValue();
        return o;
    }

    private static double parseCliNonNegativeDouble(String key, String raw) {
        if (raw == null || !STRICT_DECIMAL.matcher(raw).matches()) {
            throw new IllegalArgumentException("invalid numeric parameter '" + key + "'");
        }
        if (raw.startsWith("-")) {
            throw new IllegalArgumentException("parameter '" + key + "' must be a finite non-negative number");
        }
        double v;
        try {
            v = Double.parseDouble(raw);
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException("invalid numeric parameter '" + key + "'");
        }
        if (!Double.isFinite(v) || v < 0.0 || !Float.isFinite((float) v)) {
            throw new IllegalArgumentException("parameter '" + key + "' must be a finite non-negative number");
        }
        return v == 0.0 ? 0.0 : v;
    }

    private static long parseCliExactLong(String key, String raw, long min, long max) {
        if (raw == null || !STRICT_INT.matcher(raw).matches()) {
            throw new IllegalArgumentException(
                    "parameter '" + key + "' must be an integer in " + min + "-" + max);
        }
        if (min >= 0 && raw.startsWith("-")) {
            throw new IllegalArgumentException(
                    "parameter '" + key + "' must be an integer in " + min + "-" + max);
        }
        long v;
        try {
            v = Long.parseLong(raw);
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException(
                    "parameter '" + key + "' must be an integer in " + min + "-" + max);
        }
        if (v < min || v > max) {
            throw new IllegalArgumentException(
                    "parameter '" + key + "' must be an integer in " + min + "-" + max);
        }
        return v;
    }

    private static JSONObject ok(String op) throws Exception {
        JSONObject o = new JSONObject();
        o.put("ok", true);
        o.put("op", op);
        return o;
    }

    private static JSONObject error(String message) {
        return error(null, message);
    }

    private static JSONObject error(String op, String message) {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", false);
            if (op != null) o.put("op", op);
            o.put("error", message == null ? "unknown error" : message);
        } catch (Exception ignored) {
        }
        return o;
    }

    private static void printError(String message) {
        Map<String, Object> err = new LinkedHashMap<>();
        err.put("ok", false);
        err.put("error", message == null ? "unknown error" : message);
        System.out.println(DaemonJson.stringify(err));
        System.out.flush();
    }
}
