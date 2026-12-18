import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
    ELD_BITRATE_DEFAULT, encoderSettings, ffmpegHasEncoder, parseBitrateSetting, parseEldBitrate, parseEncoder, resolveEncoder,
    startPlan, validateFfmpegPath,
} from '../src/encoder.ts';

const FAKE = fileURLToPath(new URL('./fake-ffmpeg.mjs', import.meta.url));

test('parseEncoder: Opus unless AAC-ELD is asked, so a camera without the setting keeps Opus', () => {
    for (const v of [undefined, null, '', 'Opus', 'opus', 'inconnu', 42]) assert.equal(parseEncoder(v), 'opus', String(v));
    assert.equal(parseEncoder('AAC-ELD'), 'aac-eld');
    assert.equal(parseEncoder('aac-eld'), 'aac-eld');
});

test('parseEldBitrate: a whole number of kbit/s from 16 to 64, 32 otherwise', () => {
    assert.equal(ELD_BITRATE_DEFAULT, 32);
    for (const [v, want] of [[undefined, 32], [null, 32], ['', 32], ['24', 24], [24, 24], [16, 16], ['64', 64],
        ['15', 32], ['65', 32], ['32.5', 32], ['abc', 32], [' 24 ', 24]] as [unknown, number][]) {
        assert.equal(parseEldBitrate(v), want, String(v));
    }
});

test('validateFfmpegPath: empty, or an absolute path without control characters', () => {
    assert.equal(validateFfmpegPath(''), '');
    assert.equal(validateFfmpegPath('/opt/ffmpeg-fdk/ffmpeg'), '/opt/ffmpeg-fdk/ffmpeg');
    assert.throws(() => validateFfmpegPath('ffmpeg'), /absolu/);
    assert.throws(() => validateFfmpegPath('/opt/ff\nmpeg'), /contrôle/);
});

test('ffmpegHasEncoder: reads -encoders; a yes is kept for its path, a no is asked again', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'intercom-enc-'));
    const fake = path.join(dir, 'ffmpeg.mjs');
    fs.copyFileSync(FAKE, fake);
    fs.chmodSync(fake, 0o755);
    const before = process.env.FAKE_FFMPEG_FDK;
    try {
        delete process.env.FAKE_FFMPEG_FDK;
        assert.equal(await ffmpegHasEncoder(fake, 'libfdk_aac'), false);
        assert.equal(await ffmpegHasEncoder(fake, 'libfdk_aac'), false, 'a no stays a no');
        assert.equal(await ffmpegHasEncoder(fake, 'libopus'), true);
        process.env.FAKE_FFMPEG_FDK = '1';
        assert.equal(await ffmpegHasEncoder(fake, 'libfdk_aac'), true, 'the no was not kept');
        delete process.env.FAKE_FFMPEG_FDK;
        assert.equal(await ffmpegHasEncoder(fake, 'libfdk_aac'), true, 'the yes is kept');
        assert.equal(await ffmpegHasEncoder(path.join(dir, 'absent'), 'libfdk_aac'), false);
    } finally {
        if (before === undefined) delete process.env.FAKE_FFMPEG_FDK;
        else process.env.FAKE_FFMPEG_FDK = before;
    }
});

test('resolveEncoder: Opus with the ffmpeg of Scrypted; AAC-ELD with the ffmpeg set, which must have libfdk_aac', async () => {
    const scrypted = async () => '/usr/bin/ffmpeg';
    const yes = async () => true;
    const no = async () => false;
    const opus = { encoder: 'opus', ffmpegPath: '/usr/bin/ffmpeg', eldBitrateKbps: 32 };

    assert.deepEqual(await resolveEncoder({}, scrypted, no), opus);
    assert.deepEqual(await resolveEncoder({ encoder: 'opus', eldFfmpegPath: '/opt/x', eldBitrate: '24' }, scrypted, no), opus);

    await assert.rejects(resolveEncoder({ encoder: 'aac-eld' }, scrypted, yes), /non renseigné/);
    await assert.rejects(resolveEncoder({ encoder: 'aac-eld', eldFfmpegPath: '  ' }, scrypted, yes), /non renseigné/);

    const asked: string[] = [];
    await assert.rejects(resolveEncoder({ encoder: 'aac-eld', eldFfmpegPath: '/opt/x' }, scrypted, async (p, e) => {
        asked.push(`${p} ${e}`);
        return false;
    }), /libfdk_aac/);
    assert.deepEqual(asked, ['/opt/x libfdk_aac']);

    assert.deepEqual(await resolveEncoder({ encoder: 'aac-eld', eldFfmpegPath: '/opt/x', eldBitrate: '24' }, scrypted, yes),
        { encoder: 'aac-eld', ffmpegPath: '/opt/x', eldBitrateKbps: 24 });
    assert.deepEqual(await resolveEncoder({ encoder: 'aac-eld', eldFfmpegPath: '/opt/x' }, scrypted, yes),
        { encoder: 'aac-eld', ffmpegPath: '/opt/x', eldBitrateKbps: 32 });
});

test('encoderSettings: the encoder, then the ffmpeg path and the bitrate for AAC-ELD only', () => {
    const opus = encoderSettings({});
    assert.deepEqual(opus.map(s => s.key), ['encoder']);
    assert.equal(opus[0].value, 'Opus');
    assert.deepEqual(opus[0].choices, ['Opus', 'AAC-ELD']);

    const eld = encoderSettings({ encoder: 'aac-eld', eldFfmpegPath: '/opt/ffmpeg-fdk/ffmpeg', eldBitrate: '24' });
    assert.deepEqual(eld.map(s => s.key), ['encoder', 'eldFfmpegPath', 'eldBitrate']);
    assert.equal(eld[0].value, 'AAC-ELD');
    assert.equal(eld[1].value, '/opt/ffmpeg-fdk/ffmpeg');
    assert.equal(eld[2].value, 24);
    assert.equal(eld[2].type, 'number');
    assert.equal(encoderSettings({ encoder: 'aac-eld' })[2].value, 32);
    assert.equal(encoderSettings({ encoder: 'aac-eld' })[1].value, '');

    // texts shown to the user: "vous" or impersonal, never "tu"
    for (const s of eld) assert.ok(!/\b(tu|ton|ta|tes|toi|te)\b/i.test(`${s.title} ${s.description}`), s.key);
});

test('parseBitrateSetting: emptied, the setting is cleared and the bitrate goes back to 32', () => {
    for (const v of ['', '  ', null, undefined]) assert.equal(parseBitrateSetting(v), null, String(v));
    assert.equal(parseBitrateSetting('24'), '24');
    assert.equal(parseBitrateSetting(24), '24');
    assert.equal(parseBitrateSetting(' 64 '), '64');
    for (const v of ['15', '65', '32.5', 'abc', 0]) assert.throws(() => parseBitrateSetting(v), /de 16 à 64 kbit\/s/, String(v));
    assert.equal(parseEldBitrate(parseBitrateSetting('') ?? undefined), 32);
});

test('startPlan: a udp:// target ignores the encoder, an rtsp:// target takes the encoder of the camera', async () => {
    const scrypted = async () => '/usr/bin/ffmpeg';
    const asked: string[] = [];
    const probe = (answer: boolean) => async (p: string, e: string) => {
        asked.push(`${p} ${e}`);
        return answer;
    };
    const eld = { encoder: 'aac-eld', eldFfmpegPath: '/opt/x', eldBitrate: '24' };

    // talkd reads raw PCM: the ffmpeg of Scrypted, no probe, no encoder, whatever the setting
    assert.deepEqual(await startPlan({ kind: 'udp', host: '192.0.2.10', port: 1986 }, eld, scrypted, probe(true)),
        { ffmpegPath: '/usr/bin/ffmpeg' });
    assert.deepEqual(asked, []);

    const rtsp = { kind: 'rtsp' as const, url: 'rtsp://127.0.0.1:8554/camera_1?backchannel=1' };
    assert.deepEqual(await startPlan(rtsp, {}, scrypted, probe(true)),
        { ffmpegPath: '/usr/bin/ffmpeg', encoder: 'opus', eldBitrateKbps: 32 });
    assert.deepEqual(await startPlan(rtsp, eld, scrypted, probe(true)),
        { ffmpegPath: '/opt/x', encoder: 'aac-eld', eldBitrateKbps: 24 });
    await assert.rejects(startPlan(rtsp, eld, scrypted, probe(false)), /libfdk_aac/);
});

test('ffmpegHasEncoder: an ffmpeg that does not answer is a no once the bound is past, and it is killed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'intercom-sleep-'));
    const fake = path.join(dir, 'ffmpeg.mjs');
    fs.copyFileSync(FAKE, fake);
    fs.chmodSync(fake, 0o755);
    const pidFile = path.join(dir, 'pid');
    process.env.FAKE_FFMPEG_SLEEP = '1';
    process.env.FAKE_FFMPEG_PID = pidFile;
    try {
        const t0 = Date.now();
        const answer = ffmpegHasEncoder(fake, 'libfdk_aac', 1000);
        // the fake writes its PID once node has started: wait for it within the bound, not after
        while (!fs.existsSync(pidFile) && Date.now() - t0 < 900) await new Promise(r => setTimeout(r, 20));
        assert.equal(await answer, false);
        const took = Date.now() - t0;
        assert.ok(took >= 950 && took < 5000, `answered after ${took} ms`);
        assert.ok(fs.existsSync(pidFile), 'the fake ffmpeg started within the bound');
        await new Promise(r => setTimeout(r, 200));
        const pid = Number(fs.readFileSync(pidFile, 'utf8'));
        assert.throws(() => process.kill(pid, 0), /ESRCH/, 'the ffmpeg that does not answer is killed');
    } finally {
        delete process.env.FAKE_FFMPEG_SLEEP;
        delete process.env.FAKE_FFMPEG_PID;
    }
});
