import net from 'node:net';
import { interleavedFrame } from '../src/rtsp.ts';

// SDP shaped like go2rtc's answer for ?backchannel=1 (video + audio recvonly from the camera, backchannel sendonly);
// the real go2rtc announces Opus with payload type 0, see rtsp.test.ts
export const SDP = [
    'v=0', 'o=- 0 0 IN IP4 0.0.0.0', 's=-', 't=0 0',
    'm=video 0 RTP/AVP 96', 'a=rtpmap:96 H264/90000', 'a=control:trackID=0', 'a=recvonly',
    'm=audio 0 RTP/AVP 97', 'a=rtpmap:97 MPEG4-GENERIC/48000/1', 'a=control:trackID=1', 'a=recvonly',
    'm=audio 0 RTP/AVP 98 0 8', 'a=rtpmap:98 OPUS/48000/2', 'a=rtpmap:0 PCMU/8000', 'a=rtpmap:8 PCMA/8000',
    'a=control:trackID=2', 'a=sendonly', '',
].join('\r\n');

export interface FakeOptions {
    setupDelayMs?: number; // delay of the SETUP response
    closeAfterPlayMs?: number; // the server drops the connection after PLAY
    sdp?: string; // DESCRIBE body, SDP by default
}

export interface FakeResult {
    methods: string[];
    setupUrl: string;
    frames: Buffer[]; // interleaved frames received, with their 4 byte header
    errors: string[]; // protocol checks that failed
}

// Fake go2rtc RTSP server: assigns interleaved=4-5, sends an RTCP frame after PLAY, splits each
// response in three TCP chunks (inside the head and inside the body), then collects the RTP frames.
// `received` resolves on TEARDOWN or when the connection closes.
export function fakeGo2rtc(options: FakeOptions = {}): Promise<{ port: number; received: Promise<FakeResult>; close: () => void }> {
    return new Promise(resolve => {
        let done!: (v: FakeResult) => void;
        const received = new Promise<FakeResult>(r => done = r);
        const result: FakeResult = { methods: [], setupUrl: '', frames: [], errors: [] };

        const server = net.createServer(socket => {
            let buf = Buffer.alloc(0);
            socket.on('close', () => done(result));
            socket.on('error', () => { });

            const reply = (cseq: string, extra = '', body = '') => {
                const res = Buffer.from(`RTSP/1.0 200 OK\r\nCSeq: ${cseq}\r\n${extra}\r\n${body}`);
                const cut = Math.max(11, res.length - 20);
                socket.write(res.subarray(0, 10));
                setTimeout(() => socket.write(res.subarray(10, cut)), 5);
                setTimeout(() => socket.write(res.subarray(cut)), 10);
            };

            socket.on('data', data => {
                buf = Buffer.concat([buf, data]);
                while (buf.length) {
                    if (buf[0] === 0x24) {
                        if (buf.length < 4) return;
                        const size = 4 + buf.readUInt16BE(2);
                        if (buf.length < size) return;
                        result.frames.push(buf.subarray(0, size));
                        buf = buf.subarray(size);
                        continue;
                    }
                    const end = buf.indexOf('\r\n\r\n');
                    if (end < 0) return;
                    const head = buf.subarray(0, end).toString();
                    buf = buf.subarray(end + 4);
                    const [method, url] = head.split(' ');
                    const cseq = /CSeq: (\d+)/.exec(head)?.[1] || '0';
                    result.methods.push(method);

                    if (method === 'DESCRIBE') {
                        const sdp = options.sdp ?? SDP;
                        reply(cseq, `Content-Type: application/sdp\r\nContent-Length: ${Buffer.byteLength(sdp)}\r\n`, sdp);
                    } else if (method === 'SETUP') {
                        result.setupUrl = url;
                        if (!/Transport: RTP\/AVP\/TCP;unicast;interleaved=0-1/.test(head)) result.errors.push('SETUP transport');
                        const extra = 'Session: abc123;timeout=60\r\nTransport: RTP/AVP/TCP;unicast;interleaved=4-5\r\n';
                        setTimeout(() => reply(cseq, extra), options.setupDelayMs || 0);
                    } else if (method === 'PLAY') {
                        if (!/Session: abc123(\r|$)/.test(head)) result.errors.push('PLAY session');
                        reply(cseq);
                        setTimeout(() => socket.write(interleavedFrame(1, Buffer.alloc(8))), 20); // RTCP, must be skipped
                        if (options.closeAfterPlayMs) setTimeout(() => socket.destroy(), options.closeAfterPlayMs);
                    } else if (method === 'TEARDOWN') {
                        done(result);
                    } else {
                        reply(cseq);
                    }
                }
            });
        });

        server.listen(0, '127.0.0.1', () => {
            server.unref();
            resolve({ port: (server.address() as net.AddressInfo).port, received, close: () => server.close() });
        });
    });
}
