import { ChildProcess, spawn } from 'child_process';
import crypto from 'crypto';
import dgram from 'dgram';
import type { Encoder } from './encoder.ts';
import { ELD_BITRATE_DEFAULT } from './encoder.ts';
import { eldRtpArgs, opusRtpArgs } from './ffmpeg.ts';
import type { SdpRtpMap } from './rtsp.ts';
import { MiniRtspClient, parseSdp, trackUrl } from './rtsp.ts';

// delay between ffmpeg exit and the end of the session, so the last datagrams are relayed
const DRAIN_MS = 200;

export interface BackchannelOptions {
    url: string; // ex. rtsp://127.0.0.1:8554/camera_1?backchannel=1
    inputArguments: string[]; // ffmpeg input (HomeKit speech, test tone)
    ffmpegPath: string;
    encoder?: Encoder; // 'opus' when absent
    eldBitrateKbps?: number; // AAC-ELD only, ELD_BITRATE_DEFAULT when absent
    log: (message: string) => void;
}

export interface BackchannelSession {
    stop: () => void; // idempotent, also aborts a handshake in progress
    ready: Promise<void>; // resolves when ffmpeg runs, rejects if the session cannot start or is stopped before
    stopped: Promise<void>;
}

// Opens the go2rtc backchannel (OPTIONS / DESCRIBE / SETUP TCP / PLAY), then pipes
// ffmpeg RTP (Opus, or AAC-ELD) from a local UDP port into the interleaved channel.
// The session ends on stop(), ffmpeg exit or RTSP close.
export function startBackchannel(options: BackchannelOptions): BackchannelSession {
    const { url, inputArguments, ffmpegPath, log } = options;
    const encoder = options.encoder ?? 'opus';
    const eldBitrateKbps = options.eldBitrateKbps ?? ELD_BITRATE_DEFAULT;

    const rtsp = new MiniRtspClient(url);
    let ffmpeg: ChildProcess | undefined;
    let udp: dgram.Socket | undefined;
    let stopped = false;
    let resolveStopped!: () => void;
    const stoppedPromise = new Promise<void>(r => resolveStopped = r);

    const stop = () => {
        if (stopped) return;
        stopped = true;
        try { ffmpeg?.kill('SIGKILL'); } catch { }
        try { udp?.close(); } catch { }
        rtsp.close();
        log('intercom: arrêt');
        resolveStopped();
    };

    const checkRunning = () => {
        if (stopped) throw new Error('intercom arrêté pendant le démarrage');
    };

    const run = async () => {
        await rtsp.connect();
        checkRunning();
        await rtsp.request('OPTIONS');

        const describe = await rtsp.request('DESCRIBE', { Accept: 'application/sdp' });
        const backchannels = parseSdp(describe.body).filter(m => m.kind === 'audio' && m.direction === 'sendonly');
        if (!backchannels.length) throw new Error('pas de piste de retour audio dans le SDP (go2rtc avec ?backchannel=1 attendu)');

        // the codec of the encoder: Opus, or AAC-ELD 16 kHz (go2rtc writes it MPEG4-GENERIC)
        const offered = (r: SdpRtpMap) => encoder === 'aac-eld'
            ? r.codec === 'mpeg4-generic' && r.clockRate === 16000
            : r.codec === 'opus';
        const track = backchannels.find(m => m.rtpmaps.some(offered));
        if (!track) {
            const codecs = backchannels.flatMap(m => m.rtpmaps.map(r => r.codec)).join(', ');
            throw new Error(encoder === 'aac-eld'
                ? 'le retour audio ne propose pas l\'AAC-ELD 16 kHz (MPEG4-GENERIC/16000) : ' + codecs
                : 'le retour audio ne propose pas Opus: ' + codecs);
        }
        const rtpmap = track.rtpmaps.find(offered)!;

        // go2rtc accepts TCP only and assigns the interleaved channel itself
        const setup = await rtsp.request('SETUP', { Transport: 'RTP/AVP/TCP;unicast;interleaved=0-1' }, trackUrl(url, track.control));
        rtsp.session = setup.headers['session']?.split(';')[0];
        const channel = parseInt(/interleaved=(\d+)/.exec(setup.headers['transport'] || '')?.[1] || '0');

        await rtsp.request('PLAY', { Range: 'npt=0.000-' });
        checkRunning();

        const socket = dgram.createSocket('udp4');
        udp = socket;
        await new Promise<void>((resolve, reject) => {
            // a socket closed during bind (stop) gets neither the callback nor an error
            const onClose = () => reject(new Error('intercom arrêté pendant le démarrage'));
            socket.once('error', reject);
            socket.once('close', onClose);
            socket.bind(0, '127.0.0.1', () => {
                socket.off('error', reject);
                socket.off('close', onClose);
                resolve();
            });
        });
        checkRunning();
        socket.on('error', e => {
            log('intercom: erreur UDP ' + e.message);
            stop();
        });

        // RTP from ffmpeg forwarded immediately on the interleaved channel (RTCP goes to port+1, unused)
        socket.on('message', packet => {
            if (packet.length >= 12) rtsp.sendInterleaved(channel, packet);
        });

        // 1..2^31-1: valid for every ffmpeg version (-ssrc is int32 in older builds, uint32 in newer ones)
        const ssrc = crypto.randomInt(1, 0x7fffffff);
        log(`intercom: canal ${channel}, PT ${rtpmap.payloadType}, ${encoder === 'aac-eld' ? 'AAC-ELD' : 'OPUS'}, lancement de ffmpeg`);
        const port = socket.address().port;
        const args = encoder === 'aac-eld'
            ? eldRtpArgs(inputArguments, rtpmap.payloadType, ssrc, port, eldBitrateKbps)
            : opusRtpArgs(inputArguments, rtpmap.payloadType, ssrc, port);
        const cp = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
        ffmpeg = cp;
        cp.stderr?.on('data', data => log('ffmpeg: ' + data.toString().trim()));
        cp.on('exit', () => setTimeout(stop, DRAIN_MS));
        // ready rejects if ffmpeg cannot be launched (ex. wrong path)
        await new Promise<void>((resolve, reject) => {
            cp.once('spawn', resolve);
            cp.once('error', reject);
        });
        cp.on('error', e => {
            log('ffmpeg: ' + e.message);
            stop();
        });
        rtsp.onClose(stop);
    };

    const ready = run().catch(e => {
        stop();
        throw e;
    });
    // callers that drop the session (superseded start) do not await ready: never an unhandled rejection
    ready.catch(() => { });

    return { stop, ready, stopped: stoppedPromise };
}
