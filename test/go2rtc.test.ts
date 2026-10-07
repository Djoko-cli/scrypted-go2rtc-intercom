import assert from 'node:assert/strict';
import { ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { TEST_TONE_ARGS } from '../src/ffmpeg.ts';
import { startBackchannel } from '../src/session.ts';

// End to end against a real go2rtc binary (GO2RTC_BIN=/path/to/go2rtc npm test):
// the backchannel of an exec source writes the received Opus payloads into a file
// (the exec backchannel needs the full codec, opus/48000/2, to match the RTSP server offer).
const bin = process.env.GO2RTC_BIN;

test('backchannel session against a real go2rtc', { skip: !bin && 'GO2RTC_BIN absent', timeout: 30000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'intercom-'));
    const out = path.join(dir, 'out.opus');
    const port = 18554;
    fs.writeFileSync(path.join(dir, 'go2rtc.yaml'), [
        'app: {modules: [rtsp, exec, streams]}',
        `rtsp: {listen: "127.0.0.1:${port}"}`,
        'streams:',
        '  back:',
        // go2rtc answers 404 to a DESCRIBE without any track to play: add an audio source, like the camera has
        '    - "exec:ffmpeg -hide_banner -loglevel error -re -f lavfi -i sine=frequency=440 -c:a aac -f rtsp {output}"',
        `    - "exec:dd of=${out} status=none#backchannel=1#audio=opus/48000/2"`,
        '',
    ].join('\n'));

    const go2rtc: ChildProcess = spawn(bin!, ['-c', path.join(dir, 'go2rtc.yaml')], { stdio: ['ignore', 'pipe', 'pipe'] });
    let logs = '';
    go2rtc.stdout!.on('data', d => logs += d);
    go2rtc.stderr!.on('data', d => logs += d);

    try {
        await new Promise(r => setTimeout(r, 1000));
        const messages: string[] = [];
        const session = startBackchannel({
            url: `rtsp://127.0.0.1:${port}/back?backchannel=1`,
            inputArguments: TEST_TONE_ARGS,
            ffmpegPath: 'ffmpeg',
            log: m => messages.push(m),
        });
        await session.ready;

        // the test tone lasts 2 s, ffmpeg exits and the session stops by itself
        await session.stopped;
        await new Promise(r => setTimeout(r, 500));

        assert.ok(messages.some(m => /canal \d+, PT \d+/.test(m)), messages.join('\n'));
        assert.ok(!messages.some(m => m.startsWith('ffmpeg:')), messages.join('\n'));
        const size = fs.existsSync(out) ? fs.statSync(out).size : 0;
        // the tone gives ~6.4 kB of Opus payloads; go2rtc kills dd at TEARDOWN,
        // so the last few hundred bytes still in its pipe can be lost
        assert.ok(size > 5000, `received ${size} bytes\n${logs}`);
    } finally {
        go2rtc.kill();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
