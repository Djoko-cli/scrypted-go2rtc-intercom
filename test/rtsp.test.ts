import assert from 'node:assert/strict';
import net from 'node:net';
import { test } from 'node:test';
import { interleavedFrame, MiniRtspClient, parseSdp, trackUrl, validateRtspUrl } from '../src/rtsp.ts';
import { fakeGo2rtc, SDP } from './fake-go2rtc.ts';

test('parseSdp finds the sendonly Opus backchannel', () => {
    const medias = parseSdp(SDP);
    assert.equal(medias.length, 3);
    const back = medias.find(m => m.kind === 'audio' && m.direction === 'sendonly');
    assert.ok(back);
    assert.equal(back.control, 'trackID=2');
    assert.deepEqual(back.rtpmaps[0], { payloadType: 98, codec: 'opus', clockRate: 48000, channels: 2 });
    assert.deepEqual(back.rtpmaps[1], { payloadType: 0, codec: 'pcmu', clockRate: 8000, channels: undefined });
});

test('trackUrl', () => {
    const base = 'rtsp://127.0.0.1:8554/cam?backchannel=1';
    assert.equal(trackUrl(base, 'trackID=2'), base + '/trackID=2');
    assert.equal(trackUrl(base, undefined), base);
    assert.equal(trackUrl(base, 'rtsp://h/x/trackID=2'), 'rtsp://h/x/trackID=2');
});

test('interleavedFrame', () => {
    const rtp = Buffer.alloc(300, 1);
    const frame = interleavedFrame(4, rtp);
    assert.deepEqual([...frame.subarray(0, 4)], [0x24, 4, 1, 44]);
    assert.equal(frame.length, 304);
});

test('MiniRtspClient session against a fake go2rtc', async () => {
    const srv = await fakeGo2rtc();
    const url = `rtsp://127.0.0.1:${srv.port}/cam?backchannel=1`;
    const client = new MiniRtspClient(url, 2000);
    await client.connect();
    await client.request('OPTIONS');

    const describe = await client.request('DESCRIBE', { Accept: 'application/sdp' });
    const track = parseSdp(describe.body).find(m => m.direction === 'sendonly')!;

    const setup = await client.request('SETUP', { Transport: 'RTP/AVP/TCP;unicast;interleaved=0-1' }, trackUrl(url, track.control));
    client.session = setup.headers['session'].split(';')[0];
    const channel = parseInt(/interleaved=(\d+)/.exec(setup.headers['transport'])![1]);
    assert.equal(channel, 4);

    await client.request('PLAY');
    const rtp = Buffer.alloc(100, 7);
    rtp[0] = 0x80;
    client.sendInterleaved(channel, rtp);
    client.sendInterleaved(channel, rtp);

    let closed = 0;
    client.onClose(() => closed++);
    client.close();
    client.close(); // idempotent

    const got = await srv.received;
    assert.deepEqual(got.methods, ['OPTIONS', 'DESCRIBE', 'SETUP', 'PLAY', 'TEARDOWN']);
    assert.equal(got.setupUrl, url + '/trackID=2');
    assert.equal(got.frames.length, 2);
    assert.deepEqual(got.errors, []);
    assert.equal(got.frames[0][1], 4);
    assert.deepEqual(got.frames[0].subarray(4), rtp);

    await new Promise(r => setTimeout(r, 700));
    assert.equal(closed, 1);
    srv.close();
});

test('MiniRtspClient rejects a non 200 response', async () => {
    const server = net.createServer(s => s.on('data', d => {
        const cseq = /CSeq: (\d+)/.exec(d.toString())![1];
        s.write(`RTSP/1.0 461 Unsupported Transport\r\nCSeq: ${cseq}\r\n\r\n`);
    }));
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const client = new MiniRtspClient(`rtsp://127.0.0.1:${(server.address() as net.AddressInfo).port}/x`, 2000);
    await client.connect();
    await assert.rejects(client.request('SETUP'), /461/);
    client.close();
    server.close();
});

test('MiniRtspClient refuses credentials in the URL', async () => {
    const client = new MiniRtspClient('rtsp://u:p@127.0.0.1:8554/x');
    assert.throws(() => client.connect(), /identifiants/);
});

test('parseSdp: Opus announced with payload type 0, as the real go2rtc does', () => {
    const sdp = 'v=0\r\nm=audio 0 RTP/AVP 0\r\na=rtpmap:0 OPUS/48000/2\r\na=control:trackID=2\r\na=sendonly\r\n';
    const [m] = parseSdp(sdp);
    assert.deepEqual(m.rtpmaps, [{ payloadType: 0, codec: 'opus', clockRate: 48000, channels: 2 }]);
});

test('validateRtspUrl', () => {
    assert.equal(validateRtspUrl('rtsp://127.0.0.1:8554/cam?backchannel=1'), 'rtsp://127.0.0.1:8554/cam?backchannel=1');
    assert.throws(() => validateRtspUrl('rtsp://127.0.0.1:8554/cam\r\nX-Injected: 1'), /contrôle/);
    assert.throws(() => validateRtspUrl('rtsp://127.0.0.1:8554/a b'), /espace/);
    assert.throws(() => validateRtspUrl('http://127.0.0.1:1984/'), /schéma/);
    assert.throws(() => validateRtspUrl('rtsp://u:p@127.0.0.1:8554/cam'), /identifiants/);
    assert.throws(() => validateRtspUrl('pas une url'), /invalide/);
});

// server that answers every request with a fixed raw response
async function rawServer(raw: string | Buffer): Promise<{ url: string; close: () => void }> {
    const server = net.createServer(s => {
        s.on('error', () => { });
        s.once('data', () => s.write(raw));
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    server.unref();
    return { url: `rtsp://127.0.0.1:${(server.address() as net.AddressInfo).port}/x`, close: () => server.close() };
}

for (const [name, raw] of [
    ['non numeric Content-Length', 'RTSP/1.0 200 OK\r\nCSeq: 1\r\nContent-Length: abc\r\n\r\n'],
    ['negative Content-Length', 'RTSP/1.0 200 OK\r\nCSeq: 1\r\nContent-Length: -38\r\n\r\n'],
    ['huge Content-Length', 'RTSP/1.0 200 OK\r\nCSeq: 1\r\nContent-Length: 99999999\r\n\r\n'],
] as const) {
    test(`MiniRtspClient fails fast on ${name}`, async () => {
        const srv = await rawServer(raw);
        const client = new MiniRtspClient(srv.url, 2000);
        await client.connect();
        await assert.rejects(client.request('OPTIONS'), /Content-Length/);
        srv.close();
    });
}

test('MiniRtspClient fails on an endless response head', async () => {
    const srv = await rawServer(Buffer.alloc(200 * 1024, 'a'));
    const client = new MiniRtspClient(srv.url, 2000);
    await client.connect();
    await assert.rejects(client.request('OPTIONS'), /too large/);
    srv.close();
});
