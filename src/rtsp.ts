import net from 'net';

// Minimal RTSP client for a go2rtc backchannel session:
// OPTIONS / DESCRIBE / SETUP (TCP interleaved) / PLAY, then RTP frames sent over the same socket.

export interface RtspResponse {
    status: number;
    statusText: string;
    headers: Record<string, string>; // lower case names
    body: string;
}

export interface SdpRtpMap {
    payloadType: number;
    codec: string; // lower case, ex. "opus"
    clockRate: number;
    channels?: number;
}

export interface SdpMedia {
    kind: string; // "audio", "video"...
    direction?: string; // "sendonly", "recvonly", "sendrecv"
    control?: string;
    rtpmaps: SdpRtpMap[];
}

export function parseSdp(sdp: string): SdpMedia[] {
    const medias: SdpMedia[] = [];
    let media: SdpMedia | undefined;

    for (const raw of sdp.split(/\r?\n/)) {
        const line = raw.trim();
        if (line.startsWith('m=')) {
            media = { kind: line.substring(2).split(' ')[0], rtpmaps: [] };
            medias.push(media);
        } else if (!media) {
            continue;
        } else if (line === 'a=sendonly' || line === 'a=recvonly' || line === 'a=sendrecv' || line === 'a=inactive') {
            media.direction = line.substring(2);
        } else if (line.startsWith('a=control:')) {
            media.control = line.substring('a=control:'.length);
        } else if (line.startsWith('a=rtpmap:')) {
            const m = /^a=rtpmap:(\d+) ([^/]+)\/(\d+)(?:\/(\d+))?/.exec(line);
            if (m) {
                media.rtpmaps.push({
                    payloadType: parseInt(m[1]),
                    codec: m[2].toLowerCase(),
                    clockRate: parseInt(m[3]),
                    channels: m[4] ? parseInt(m[4]) : undefined,
                });
            }
        }
    }

    return medias;
}

// URL of a track for SETUP: absolute control or control appended to the base URL.
// go2rtc reads the track id after the last "=", so "...?backchannel=1/trackID=2" is valid.
export function trackUrl(baseUrl: string, control?: string): string {
    if (!control || control === '*') return baseUrl;
    if (/^rtsps?:\/\//i.test(control)) return control;
    return baseUrl.replace(/\/$/, '') + '/' + control;
}

// RTP over RTSP interleaved frame (RFC 2326, 10.12)
export function interleavedFrame(channel: number, packet: Buffer): Buffer {
    const header = Buffer.from([0x24, channel & 0xff, (packet.length >> 8) & 0xff, packet.length & 0xff]);
    return Buffer.concat([header, packet]);
}

// limits against a buggy or hostile server (go2rtc answers are a few hundred bytes)
const MAX_BODY = 64 * 1024;
const MAX_BUFFER = 128 * 1024;

// a URL usable in an RTSP request line: rtsp(s) scheme, no whitespace or control character
export function validateRtspUrl(url: string): string {
    if (/[\s\x00-\x1f\x7f]/.test(url)) throw new Error('URL invalide : espace ou caractère de contrôle');
    let u: URL;
    try {
        u = new URL(url);
    } catch {
        throw new Error('URL invalide : ' + url);
    }
    if (u.protocol !== 'rtsp:' && u.protocol !== 'rtsps:') throw new Error('URL invalide : schéma rtsp:// attendu');
    if (u.username || u.password) throw new Error('URL invalide : pas d\'identifiants, utiliser rtsp://127.0.0.1');
    return url;
}

export class MiniRtspClient {
    session?: string;

    private socket?: net.Socket;
    private cseq = 0;
    private buffer = Buffer.alloc(0);
    private waiting?: { resolve: (res: RtspResponse) => void; reject: (err: Error) => void };
    private closed = false;
    private closeHandlers: (() => void)[] = [];

    url: string;
    timeoutMs: number;

    constructor(url: string, timeoutMs = 5000) {
        this.url = url;
        this.timeoutMs = timeoutMs;
    }

    connect(): Promise<void> {
        validateRtspUrl(this.url);
        const u = new URL(this.url);

        return new Promise((resolve, reject) => {
            // URL.hostname keeps the brackets of an IPv6 address
            const socket = net.connect({ host: u.hostname.replace(/^\[(.*)\]$/, '$1'), port: parseInt(u.port || '554') });
            this.socket = socket;
            socket.setNoDelay(true);

            const timer = setTimeout(() => {
                reject(new Error('RTSP connect timeout'));
                this.close();
            }, this.timeoutMs);

            socket.once('connect', () => {
                clearTimeout(timer);
                resolve();
            });
            socket.on('data', data => this.onData(data));
            socket.on('error', err => {
                clearTimeout(timer);
                reject(err);
                this.waiting?.reject(err);
                this.waiting = undefined;
            });
            socket.on('close', () => {
                clearTimeout(timer);
                reject(new Error('RTSP connection closed')); // no effect once connected
                this.waiting?.reject(new Error('RTSP connection closed'));
                this.waiting = undefined;
                this.closed = true;
                for (const handler of this.closeHandlers.splice(0)) handler();
            });
        });
    }

    onClose(handler: () => void) {
        if (this.closed) handler();
        else this.closeHandlers.push(handler);
    }

    request(method: string, headers: Record<string, string> = {}, url = this.url): Promise<RtspResponse> {
        if (!this.socket || this.closed) return Promise.reject(new Error('RTSP not connected'));
        if (this.waiting) return Promise.reject(new Error('RTSP request already pending'));

        let text = `${method} ${url} RTSP/1.0\r\nCSeq: ${++this.cseq}\r\nUser-Agent: scrypted-go2rtc-intercom\r\n`;
        if (this.session) text += `Session: ${this.session}\r\n`;
        for (const [k, v] of Object.entries(headers)) text += `${k}: ${v}\r\n`;
        text += '\r\n';

        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.waiting = undefined;
                reject(new Error(`RTSP ${method} timeout`));
            }, this.timeoutMs);

            this.waiting = {
                resolve: res => {
                    clearTimeout(timer);
                    if (res.status !== 200) reject(new Error(`RTSP ${method} failed: ${res.status} ${res.statusText}`));
                    else resolve(res);
                },
                reject: err => {
                    clearTimeout(timer);
                    reject(err);
                },
            };
            this.socket!.write(text);
        });
    }

    sendInterleaved(channel: number, packet: Buffer) {
        if (this.socket && !this.closed) this.socket.write(interleavedFrame(channel, packet));
    }

    // best effort TEARDOWN, then close the socket (idempotent); a pending request is rejected at once
    close() {
        if (!this.socket || this.closed) return;
        this.closed = true;
        this.waiting?.reject(new Error('RTSP closed'));
        this.waiting = undefined;
        try {
            if (this.session) {
                this.socket.write(`TEARDOWN ${this.url} RTSP/1.0\r\nCSeq: ${++this.cseq}\r\nSession: ${this.session}\r\n\r\n`);
            }
        } catch {
        }
        this.socket.end();
        setTimeout(() => this.socket?.destroy(), 500);
    }

    // closes the connection on a protocol error, rejecting the pending request with it
    private fail(err: Error) {
        this.waiting?.reject(err);
        this.waiting = undefined;
        this.buffer = Buffer.alloc(0);
        this.close();
    }

    private onData(data: Buffer) {
        if (this.closed) return;
        this.buffer = Buffer.concat([this.buffer, data]);
        if (this.buffer.length > MAX_BUFFER) return this.fail(new Error('RTSP response too large'));

        while (this.buffer.length > 0) {
            // interleaved frame from the server (ex. RTCP): skip it
            if (this.buffer[0] === 0x24) {
                if (this.buffer.length < 4) return;
                const size = 4 + this.buffer.readUInt16BE(2);
                if (this.buffer.length < size) return;
                this.buffer = this.buffer.subarray(size);
                continue;
            }

            const end = this.buffer.indexOf('\r\n\r\n');
            if (end < 0) return;

            const head = this.buffer.subarray(0, end).toString();
            const lines = head.split('\r\n');
            const headers: Record<string, string> = {};
            for (const line of lines.slice(1)) {
                const i = line.indexOf(':');
                if (i > 0) headers[line.substring(0, i).trim().toLowerCase()] = line.substring(i + 1).trim();
            }

            const contentLength = headers['content-length'] || '0';
            if (!/^\d+$/.test(contentLength) || parseInt(contentLength) > MAX_BODY)
                return this.fail(new Error('RTSP invalid Content-Length: ' + contentLength.substring(0, 20)));
            const length = parseInt(contentLength);
            if (this.buffer.length < end + 4 + length) return;

            const body = this.buffer.subarray(end + 4, end + 4 + length).toString();
            this.buffer = this.buffer.subarray(end + 4 + length);

            const m = /^RTSP\/1\.0 (\d+) ?(.*)$/.exec(lines[0]);
            const res: RtspResponse = { status: m ? parseInt(m[1]) : 0, statusText: m ? m[2] : lines[0], headers, body };

            const waiting = this.waiting;
            this.waiting = undefined;
            waiting?.resolve(res);
        }
    }
}
