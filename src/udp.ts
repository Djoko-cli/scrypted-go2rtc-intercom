import { spawn } from 'child_process';
import { pcmUdpArgs } from './ffmpeg.ts';
import type { BackchannelSession } from './session.ts';

export interface UdpVoiceOptions {
    host: string;
    port: number;
    inputArguments: string[]; // ffmpeg input (HomeKit speech, test tone)
    ffmpegPath: string;
    log: (message: string) => void;
}

// Sends the speech straight to a UDP receiver (talkd), as the returnAudioTarget of homebridge-camera-ffmpeg does:
// no handshake, ffmpeg writes the datagrams itself. The session ends on stop() or ffmpeg exit.
export function startUdpVoice(options: UdpVoiceOptions): BackchannelSession {
    const { host, port, inputArguments, ffmpegPath, log } = options;

    let stopped = false;
    let resolveStopped!: () => void;
    const stoppedPromise = new Promise<void>(r => resolveStopped = r);

    log(`intercom: UDP vers ${host}:${port}, lancement de ffmpeg`);
    const cp = spawn(ffmpegPath, pcmUdpArgs(inputArguments, host, port), { stdio: ['ignore', 'ignore', 'pipe'] });

    const stop = () => {
        if (stopped) return;
        stopped = true;
        try { cp.kill('SIGKILL'); } catch { }
        log('intercom: arrêt');
        resolveStopped();
    };

    cp.stderr?.on('data', data => log('ffmpeg: ' + data.toString().trim()));
    cp.on('exit', stop);
    // ready rejects if ffmpeg cannot be launched (ex. wrong path); a later error stops the session
    const ready = new Promise<void>((resolve, reject) => {
        cp.once('spawn', resolve);
        cp.on('error', e => {
            log('ffmpeg: ' + e.message);
            reject(e);
            stop();
        });
    });
    // callers that drop the session (superseded start) do not await ready: never an unhandled rejection
    ready.catch(() => { });

    return { stop, ready, stopped: stoppedPromise };
}
