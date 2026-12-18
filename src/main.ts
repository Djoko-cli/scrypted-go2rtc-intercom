import sdk, {
    FFmpegInput, Intercom, MediaObject, MixinDeviceBase, MixinProvider, ScryptedDeviceBase, ScryptedDeviceType,
    ScryptedInterface, ScryptedMimeTypes, Setting, Settings, SettingValue, VideoCamera, WritableDeviceState,
} from '@scrypted/sdk';
import type { EncoderChoice, StoredEncoder } from './encoder.ts';
import { ELD_BITRATE_MAX, ELD_BITRATE_MIN, encoderSettings, parseEncoder, resolveEncoder, validateFfmpegPath } from './encoder.ts';
import { TEST_TONE_ARGS, TEST_TONE_UDP_ARGS } from './ffmpeg.ts';
import { startBackchannel } from './session.ts';
import { parseTarget } from './target.ts';
import { startUdpVoice } from './udp.ts';

const { mediaManager } = sdk;

const GROUP = 'Interphone go2rtc';
const GROUP_KEY = 'go2rtcIntercom';

const TEST_INPUT: FFmpegInput = { inputArguments: TEST_TONE_ARGS };
const TEST_UDP_INPUT: FFmpegInput = { inputArguments: TEST_TONE_UDP_ARGS };

class IntercomMixin extends MixinDeviceBase<VideoCamera & Settings> implements Intercom, Settings {
    private generation = 0;
    private stopSession?: () => void;

    get backchannelUrl(): string {
        return this.storage.getItem('backchannelUrl') || '';
    }

    // encoder of the speech: no key stored (a camera set up before) means Opus
    private storedEncoder(): StoredEncoder {
        return {
            encoder: this.storage.getItem('encoder'),
            eldFfmpegPath: this.storage.getItem('eldFfmpegPath'),
            eldBitrate: this.storage.getItem('eldBitrate'),
        };
    }

    async getSettings(): Promise<Setting[]> {
        const settings: Setting[] = this.mixinDeviceInterfaces.includes(ScryptedInterface.Settings)
            ? await this.mixinDevice.getSettings()
            : [];

        settings.push(
            {
                key: `${GROUP_KEY}:backchannelUrl`,
                group: GROUP,
                title: 'URL du retour audio',
                description: 'Retour audio go2rtc : flux de base de la caméra (celui qui porte la session HomeKit), ex. rtsp://127.0.0.1:8554/camera_1?backchannel=1. '
                    + 'Ou haut-parleurs d\'un Mac par talkd (PTZBot) : udp://<adresse IPv4 du Mac>:1986, PCM 16 kHz en paquets de 20 ms.',
                value: this.backchannelUrl,
                placeholder: 'rtsp://127.0.0.1:8554/<flux>?backchannel=1',
            },
            ...encoderSettings(this.storedEncoder()).map(s => ({ ...s, key: `${GROUP_KEY}:${s.key}`, group: GROUP })),
            {
                key: `${GROUP_KEY}:test`,
                group: GROUP,
                title: 'Tester le haut-parleur',
                description: 'Joue trois bips (2 s) sur le haut-parleur, par le même chemin que la parole.',
                type: 'button',
            },
        );
        return settings;
    }

    async putSetting(key: string, value: SettingValue): Promise<void> {
        if (key === `${GROUP_KEY}:backchannelUrl`) {
            const url = String(value ?? '').trim();
            if (url) parseTarget(url);
            this.storage.setItem('backchannelUrl', url);
            this.onDeviceEvent(ScryptedInterface.Settings, undefined).catch(() => { });
            return;
        }
        if (key === `${GROUP_KEY}:encoder`) {
            this.storage.setItem('encoder', parseEncoder(value));
            this.onDeviceEvent(ScryptedInterface.Settings, undefined).catch(() => { });
            return;
        }
        if (key === `${GROUP_KEY}:eldFfmpegPath`) {
            this.storage.setItem('eldFfmpegPath', validateFfmpegPath(String(value ?? '').trim()));
            this.onDeviceEvent(ScryptedInterface.Settings, undefined).catch(() => { });
            return;
        }
        if (key === `${GROUP_KEY}:eldBitrate`) {
            const kbps = Number(value);
            if (!Number.isInteger(kbps) || kbps < ELD_BITRATE_MIN || kbps > ELD_BITRATE_MAX)
                throw new Error(`Débit attendu de ${ELD_BITRATE_MIN} à ${ELD_BITRATE_MAX} kbit/s`);
            this.storage.setItem('eldBitrate', String(kbps));
            this.onDeviceEvent(ScryptedInterface.Settings, undefined).catch(() => { });
            return;
        }
        if (key === `${GROUP_KEY}:test`) {
            const url = this.requireUrl();
            await this.start(this.supersede(), url, parseTarget(url).kind === 'udp' ? TEST_UDP_INPUT : TEST_INPUT);
            return;
        }
        return this.mixinDevice.putSetting(key, value);
    }

    async startIntercom(media: MediaObject): Promise<void> {
        const url = this.requireUrl();
        // generation taken before any await: a stopIntercom during the conversion cancels this start
        const generation = this.supersede();
        const input = await mediaManager.convertMediaObjectToJSON<FFmpegInput>(media, ScryptedMimeTypes.FFmpegInput);
        await this.start(generation, url, input);
    }

    async stopIntercom(): Promise<void> {
        this.supersede();
    }

    release() {
        this.supersede();
        super.release();
    }

    private requireUrl(): string {
        const url = this.backchannelUrl;
        if (!url) throw new Error('URL du retour audio non renseignée');
        return url;
    }

    // invalidates any start in progress and stops the current session
    private supersede(): number {
        this.stopSession?.();
        this.stopSession = undefined;
        return ++this.generation;
    }

    private async start(generation: number, url: string, input: FFmpegInput) {
        if (generation !== this.generation) return;
        if (!input.inputArguments?.length) throw new Error('entrée audio sans arguments ffmpeg');

        const target = parseTarget(url);
        const log = (message: string) => this.console.log(message);

        let session: { stop: () => void; ready: Promise<void> };
        if (target.kind === 'udp') {
            // talkd reads raw PCM: the encoder setting does not apply
            const ffmpegPath = await mediaManager.getFFmpegPath();
            if (generation !== this.generation) return;
            session = startUdpVoice({ host: target.host, port: target.port, inputArguments: input.inputArguments, ffmpegPath, log });
        } else {
            let choice: EncoderChoice;
            try {
                choice = await resolveEncoder(this.storedEncoder(), () => mediaManager.getFFmpegPath());
            } catch (e) {
                if (generation !== this.generation) return;
                this.console.error('intercom: ' + (e as Error).message);
                throw e;
            }
            if (generation !== this.generation) return;
            session = startBackchannel({
                url, inputArguments: input.inputArguments, ffmpegPath: choice.ffmpegPath,
                encoder: choice.encoder, eldBitrateKbps: choice.eldBitrateKbps, log,
            });
        }
        // registered before the handshake, so stopIntercom can abort it
        this.stopSession = session.stop;

        try {
            await session.ready;
        } catch (e) {
            if (generation !== this.generation) return; // stopped or superseded meanwhile
            this.console.error('intercom: échec du démarrage', e);
            throw e;
        }
    }
}

class IntercomProvider extends ScryptedDeviceBase implements MixinProvider {
    async canMixin(type: ScryptedDeviceType, interfaces: string[]): Promise<string[] | null | undefined> {
        if (type !== ScryptedDeviceType.Camera && type !== ScryptedDeviceType.Doorbell) return null;
        if (!interfaces.includes(ScryptedInterface.VideoCamera) || interfaces.includes(ScryptedInterface.Intercom)) return null;
        return [ScryptedInterface.Intercom, ScryptedInterface.Settings];
    }

    async getMixin(mixinDevice: any, mixinDeviceInterfaces: ScryptedInterface[], mixinDeviceState: WritableDeviceState) {
        return new IntercomMixin({
            mixinDevice,
            mixinDeviceInterfaces,
            mixinDeviceState,
            mixinProviderNativeId: this.nativeId,
        });
    }

    async releaseMixin(id: string, mixinDevice: any) {
        await mixinDevice.release();
    }
}

export default new IntercomProvider();
