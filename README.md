# go2rtc Intercom for Scrypted

[English](#english) · [Français](#français)

## English

A Scrypted plugin that adds two-way audio (`Intercom`) to existing RTSP cameras whose speaker is reachable through a go2rtc backchannel (`?backchannel=1`). Scrypted's HomeKit plugin then shows the microphone button in the Home app, and speech goes to the camera speaker.

Built for Logitech Circle View cameras (Opus) and the Aqara G4 doorbell (AAC-ELD only), paired to go2rtc as a HomeKit controller (go2rtc with HomeKit backchannel support). It works with any go2rtc stream whose backchannel accepts Opus, or AAC-ELD at 16 kHz with an ffmpeg built with libfdk_aac. The encoder is a setting of each camera.

### How it works

```
Home app ─▶ Scrypted HomeKit ─startIntercom─▶ this plugin ─ffmpeg RTP, Opus or AAC-ELD─▶ RTSP interleaved
          ─▶ go2rtc rtsp://127.0.0.1:8554/<stream>?backchannel=1 ─▶ camera speaker
```

1. HomeKit calls `startIntercom` with the iPhone audio as an ffmpeg input.
2. The plugin opens an RTSP session to go2rtc (OPTIONS, DESCRIBE, SETUP over TCP, PLAY) and picks the `sendonly` audio track that offers the codec of the camera encoder: Opus, or `MPEG4-GENERIC/16000` for AAC-ELD. If go2rtc does not offer it, the session stops and the console says what go2rtc offers.
3. ffmpeg encodes Opus 48 kHz mono in 20 ms frames, or AAC-ELD 16 kHz mono in frames of 480 samples (30 ms), one frame per RTP packet. It sends RTP to a local UDP port, and the plugin relays each packet on the interleaved channel.
4. `stopIntercom`, the end of ffmpeg or the end of the RTSP connection stops everything.

### Requirements

- **go2rtc with two-way audio for HomeKit cameras that use Opus**: pull request [AlexxIT/go2rtc#2551](https://github.com/AlexxIT/go2rtc/pull/2551), open as of December 2026. Until it is merged, build go2rtc from its branch, [`pr/homekit-backchannel`](https://github.com/Djoko-cli/go2rtc/tree/pr/homekit-backchannel) of the Djoko-cli/go2rtc fork. Pull request [#2550](https://github.com/AlexxIT/go2rtc/pull/2550) fixes the audio timestamps of the same cameras.
- **For AAC-ELD cameras**: go2rtc that offers an AAC-ELD backchannel to HomeKit cameras without Opus and accepts it from an RTSP client, as the [`motion/homekit-events`](https://github.com/Djoko-cli/go2rtc/tree/motion/homekit-events) branch of the same fork (after [AlexxIT/go2rtc#2743](https://github.com/AlexxIT/go2rtc/pull/2743)), and an ffmpeg built with libfdk_aac (see below).
- **A HomeKit camera with a speaker, paired with go2rtc** (a `homekit://` source), whose go2rtc stream Scrypted reaches on 127.0.0.1.
- **Scrypted** and its HomeKit plugin.

### Setup

1. Build and deploy: `npm install`, `npm run build`, `npx scrypted login <host>`, then `npm run scrypted-deploy <host>`.
2. In Scrypted, open each camera, go to **Extensions** and enable **go2rtc Intercom**.
3. In the camera settings, under **Interphone go2rtc**, set the URL to the go2rtc stream that carries the camera session, for example `rtsp://127.0.0.1:8554/camera_1?backchannel=1`. Use the base stream, not a derived ffmpeg stream. Leave **Encodeur** on Opus, unless the camera takes AAC-ELD only (next section).
4. Press **Tester le haut-parleur**: the camera plays three beeps.
5. Restart the HomeKit plugin so it picks up the new `Intercom` interface.

Scrypted must reach go2rtc on 127.0.0.1 (same host, host network): go2rtc does not require RTSP credentials from localhost, and the plugin refuses credentials in the URL.

### AAC-ELD cameras (Aqara G4)

Some HomeKit cameras take two-way audio in AAC-ELD only. For them, set **Encodeur** to AAC-ELD. The plugin then encodes with libfdk_aac, the only AAC-ELD encoder of ffmpeg.

- **The ffmpeg with libfdk_aac is not provided.** The license of libfdk_aac does not allow it in this MIT package, and the ffmpeg of Scrypted does not have it. Build your own (a static ffmpeg works), make it visible read-only in the Scrypted container, and set its absolute path in **ffmpeg AAC-ELD**, for example `/opt/ffmpeg-fdk/ffmpeg`.
- It needs: the encoder `libfdk_aac`, the decoder `libopus` (the speech of the Home app reaches the plugin in Opus), the demuxers `rtsp` and `lavfi`, the muxer `rtp`, the protocols `tcp`, `udp` and `rtp`, and the filters `sine` and `volume` (for **Tester le haut-parleur**).
- **Débit AAC-ELD**: 32 kbit/s by default, from 16 to 64. Below 28 kbit/s (mono, 16 kHz), libfdk_aac adds SBR by itself, which some cameras do not decode.
- At each start, the plugin checks that this ffmpeg lists `libfdk_aac` and that the go2rtc backchannel offers `MPEG4-GENERIC/16000`. Otherwise it stops and says why in the console of the camera.

The ffmpeg arguments: `-acodec libfdk_aac -profile:a aac_eld -ar 16000 -ac 1 -frame_length 480 -flags +global_header -b:a 32k -muxdelay 0 -f rtp`. HomeKit frames are 480 samples (512 without `-frame_length`), libfdk_aac refuses RTP without the global header, and `-muxdelay 0` sends each frame in its own packet (ffmpeg groups up to 0.7 s of frames otherwise).

### UDP mode (talkd)

For a camera whose speaker is a Mac running [PTZBot](https://github.com/Djoko-cli/ptzbot) (`talkd`), set the URL to `udp://<IPv4 address of the Mac>:1986` instead. There is no RTSP session: ffmpeg converts the speech to raw PCM (16-bit little-endian, 16 kHz, mono) and sends one 640-byte datagram every 20 ms, the format `talkd` reads (the same as the `returnAudioTarget` of homebridge-camera-ffmpeg). `talkd` must accept the address the plugin sends from (its `allowedSources`): with Scrypted on the host network, the address of its host. **Tester le haut-parleur** plays the three beeps on the Mac speakers.

```
Home app ─▶ Scrypted HomeKit ─startIntercom─▶ this plugin ─ffmpeg PCM 16 kHz─▶ UDP ─▶ talkd ─▶ Mac speakers
```

### Tests

```bash
npm test
```

An end-to-end test runs against a real go2rtc binary when `GO2RTC_BIN` is set.

### Leak guard

This repository may become public, so `.githooks/` holds a guard that refuses a commit or a push that would leak a real identifier: private, Tailscale or link-local IPv4 addresses, IPv6 ULA or global addresses, MAC addresses, Tailscale host names, `/Users/<name>` paths, and the values of a local list. It examines file names, added lines (binary files included), commit messages, author, committer and tagger names, annotated tags, the names of pushed branches and tags, and the pushed head (file names, and contents against the local list). When it cannot read what it must examine, it refuses.

- Install it once per clone, and again after each update of `.githooks/`: `.githooks/essai-garde.sh --installe`. It copies the guard into `.git/hooks`, so it still runs on an older branch, in a `git worktree` and after the repository is moved.
- Create `garde.local.txt` at the root of the repository (ignored by git, never shared): one real value per line (names, rooms, devices, network names…), written with its accents. Empty lines and lines starting with `#` are ignored, and a value is found whatever its case and accents. A `git worktree` uses the list of the main repository. Without the list, every commit is refused.
- The push check is the one that counts: `rebase`, `cherry-pick`, `am` and `merge` skip the commit check, and `git commit -m` keeps the lines that start with `#`. Push with the `git` command line: an app that does not call `git` skips the hooks. To tell new commits from published ones, the push check asks the remote for its branches (`git ls-remote`); without an answer, it examines the whole pushed history.
- It needs `perl` with the `Encode` and `Unicode::Normalize` modules (shipped with macOS).
- `.githooks/essai-garde.sh` replays the guard's scenarios on throwaway repositories, and `.githooks/essai-garde.sh --historique` runs the push check over the whole history of the repository.
- In tests and examples, use only made-up values: `192.0.2.x`, `2001:db8::1`, `fd00::1`, `02:00:00:00:00:01`. Never bypass the guard with `--no-verify`.

## Français

Un plugin Scrypted qui ajoute l'audio bidirectionnel (`Intercom`) à des caméras RTSP existantes dont le haut-parleur est joignable par un retour audio go2rtc (`?backchannel=1`). Le plugin HomeKit de Scrypted affiche alors le bouton micro dans l'app Maison, et la parole part vers le haut-parleur de la caméra.

Conçu pour des Logitech Circle View (Opus) et la sonnette Aqara G4 (AAC-ELD seulement), appairées à go2rtc en contrôleur HomeKit (go2rtc avec retour audio HomeKit). Il fonctionne avec tout flux go2rtc dont le retour audio accepte l'Opus, ou l'AAC-ELD à 16 kHz avec un ffmpeg construit avec libfdk_aac. L'encodeur est un réglage de chaque caméra.

### Fonctionnement

```
App Maison ─▶ Scrypted HomeKit ─startIntercom─▶ ce plugin ─RTP ffmpeg, Opus ou AAC-ELD─▶ RTSP entrelacé
           ─▶ go2rtc rtsp://127.0.0.1:8554/<flux>?backchannel=1 ─▶ haut-parleur de la caméra
```

1. HomeKit appelle `startIntercom` avec l'audio de l'iPhone sous forme d'entrée ffmpeg.
2. Le plugin ouvre une session RTSP vers go2rtc (OPTIONS, DESCRIBE, SETUP en TCP, PLAY) et choisit la piste audio `sendonly` qui propose le codec de l'encodeur de la caméra : l'Opus, ou `MPEG4-GENERIC/16000` pour l'AAC-ELD. Si go2rtc ne le propose pas, la session s'arrête et la console dit ce que go2rtc propose.
3. ffmpeg encode en Opus 48 kHz mono, par trames de 20 ms, ou en AAC-ELD 16 kHz mono, par trames de 480 échantillons (30 ms), une trame par paquet RTP. Il envoie le RTP sur un port UDP local, et le plugin relaie chaque paquet sur le canal entrelacé.
4. `stopIntercom`, la fin de ffmpeg ou la fin de la connexion RTSP arrête tout.

### Prérequis

- **go2rtc avec l'audio bidirectionnel pour les caméras HomeKit en Opus** : pull request [AlexxIT/go2rtc#2551](https://github.com/AlexxIT/go2rtc/pull/2551), ouverte en décembre 2026. En attendant sa fusion, construire go2rtc depuis sa branche, [`pr/homekit-backchannel`](https://github.com/Djoko-cli/go2rtc/tree/pr/homekit-backchannel) du fork Djoko-cli/go2rtc. La pull request [#2550](https://github.com/AlexxIT/go2rtc/pull/2550) corrige l'horodatage de l'audio des mêmes caméras.
- **Pour les caméras en AAC-ELD** : un go2rtc qui offre un retour AAC-ELD aux caméras HomeKit sans Opus et l'accepte d'un client RTSP, comme la branche [`motion/homekit-events`](https://github.com/Djoko-cli/go2rtc/tree/motion/homekit-events) du même fork (d'après [AlexxIT/go2rtc#2743](https://github.com/AlexxIT/go2rtc/pull/2743)), et un ffmpeg construit avec libfdk_aac (voir plus bas).
- **Une caméra HomeKit avec haut-parleur, appairée à go2rtc** (source `homekit://`), dont Scrypted joint le flux go2rtc sur 127.0.0.1.
- **Scrypted** et son plugin HomeKit.

### Installation

1. Construire et déployer : `npm install`, `npm run build`, `npx scrypted login <hôte>`, puis `npm run scrypted-deploy <hôte>`.
2. Dans Scrypted, ouvrir chaque caméra, aller dans **Extensions** et activer **go2rtc Intercom**.
3. Dans les réglages de la caméra, section **Interphone go2rtc**, renseigner l'URL du flux go2rtc qui porte la session de la caméra, par exemple `rtsp://127.0.0.1:8554/camera_1?backchannel=1`. Prendre le flux de base, pas un flux ffmpeg dérivé. Laisser **Encodeur** sur Opus, sauf pour une caméra qui n'accepte que l'AAC-ELD (section suivante).
4. Appuyer sur **Tester le haut-parleur** : la caméra joue trois bips.
5. Redémarrer le plugin HomeKit pour qu'il prenne en compte la nouvelle interface `Intercom`.

Scrypted doit joindre go2rtc sur 127.0.0.1 (même hôte, réseau hôte) : go2rtc n'exige pas d'identifiants RTSP depuis localhost, et le plugin refuse les identifiants dans l'URL.

### Caméras en AAC-ELD (Aqara G4)

Certaines caméras HomeKit n'acceptent l'audio bidirectionnel qu'en AAC-ELD. Pour elles, régler **Encodeur** sur AAC-ELD. Le plugin encode alors avec libfdk_aac, le seul encodeur AAC-ELD de ffmpeg.

- **Le ffmpeg avec libfdk_aac n'est pas fourni.** La licence de libfdk_aac ne permet pas de le livrer dans ce paquet MIT, et le ffmpeg de Scrypted ne l'a pas. Construire le sien (un ffmpeg statique convient), le rendre visible en lecture seule dans le conteneur Scrypted, et renseigner son chemin absolu dans **ffmpeg AAC-ELD**, par exemple `/opt/ffmpeg-fdk/ffmpeg`.
- Il lui faut : l'encodeur `libfdk_aac`, le décodeur `libopus` (la parole de l'app Maison arrive au plugin en Opus), les démuxeurs `rtsp` et `lavfi`, le muxeur `rtp`, les protocoles `tcp`, `udp` et `rtp`, et les filtres `sine` et `volume` (pour **Tester le haut-parleur**).
- **Débit AAC-ELD** : 32 kbit/s par défaut, de 16 à 64. En dessous de 28 kbit/s (mono, 16 kHz), libfdk_aac ajoute de lui-même le SBR, que certaines caméras ne décodent pas.
- À chaque démarrage, le plugin vérifie que ce ffmpeg liste `libfdk_aac` et que le retour audio de go2rtc propose `MPEG4-GENERIC/16000`. Sinon, il s'arrête et dit pourquoi dans la console de la caméra.

Les arguments de ffmpeg : `-acodec libfdk_aac -profile:a aac_eld -ar 16000 -ac 1 -frame_length 480 -flags +global_header -b:a 32k -muxdelay 0 -f rtp`. Les trames HomeKit font 480 échantillons (512 sans `-frame_length`), libfdk_aac refuse le RTP sans l'en-tête global, et `-muxdelay 0` envoie chaque trame dans son propre paquet (sinon ffmpeg en regroupe jusqu'à 0,7 s).

### Mode UDP (talkd)

Pour une caméra dont le haut-parleur est un Mac où tourne [PTZBot](https://github.com/Djoko-cli/ptzbot) (`talkd`), renseigner plutôt l'URL `udp://<adresse IPv4 du Mac>:1986`. Il n'y a pas de session RTSP : ffmpeg convertit la parole en PCM brut (16 bits petit-boutiste, 16 kHz, mono) et envoie un paquet de 640 octets toutes les 20 ms, le format que lit `talkd` (le même que le `returnAudioTarget` de homebridge-camera-ffmpeg). `talkd` doit accepter l'adresse d'où le plugin envoie (ses `allowedSources`) : avec Scrypted en réseau hôte, l'adresse de son hôte. **Tester le haut-parleur** joue les trois bips sur les haut-parleurs du Mac.

```
App Maison ─▶ Scrypted HomeKit ─startIntercom─▶ ce plugin ─PCM 16 kHz ffmpeg─▶ UDP ─▶ talkd ─▶ haut-parleurs du Mac
```

### Tests

```bash
npm test
```

Un essai de bout en bout tourne contre un vrai binaire go2rtc quand `GO2RTC_BIN` est défini.

### Garde anti-fuite

Ce dépôt peut devenir public. Son dossier `.githooks/` contient un garde qui refuse tout commit ou push qui laisserait fuir un identifiant réel : adresses IPv4 privées, Tailscale ou de lien local, adresses IPv6 ULA ou globales, adresses MAC, noms d'hôte Tailscale, chemins `/Users/<nom>` et valeurs d'une liste locale. Il examine les noms de fichiers, les lignes ajoutées (binaires compris), les messages de commit, les noms d'auteur, de committer et de tagger, les tags annotés, les noms des branches et des tags poussés, et la tête poussée (noms de fichiers, et contenu comparé à la liste locale). Quand il ne peut pas lire ce qu'il doit examiner, il refuse.

- L'installer une fois par clone, puis après chaque mise à jour de `.githooks/` : `.githooks/essai-garde.sh --installe`. Il copie le garde dans `.git/hooks` : il agit encore sur une ancienne branche, dans une copie `git worktree` et après un déplacement du dépôt.
- Créer `garde.local.txt` à la racine du dépôt (ignoré par git, jamais partagé) : une valeur réelle par ligne (noms, pièces, appareils, noms de réseau…), écrite avec ses accents. Les lignes vides et celles qui commencent par `#` sont ignorées, et une valeur est trouvée quelles que soient sa casse et ses accents. Une copie `git worktree` se sert de la liste du dépôt principal. Sans liste, tout commit est refusé.
- C'est le contrôle du push qui compte : `rebase`, `cherry-pick`, `am` et `merge` sautent celui du commit, et `git commit -m` garde les lignes qui commencent par `#`. Pousser avec `git` en ligne de commande : une app qui n'appelle pas `git` saute les crochets. Pour distinguer les commits neufs des commits publiés, le contrôle du push demande ses branches au dépôt distant (`git ls-remote`) ; sans réponse, il examine tout l'historique poussé.
- Il faut `perl`, avec les modules `Encode` et `Unicode::Normalize` (fournis avec macOS).
- `.githooks/essai-garde.sh` rejoue les scénarios du garde sur des dépôts jetables, et `.githooks/essai-garde.sh --historique` passe le contrôle du push sur tout l'historique du dépôt.
- Dans les tests et les exemples, seulement des valeurs inventées : `192.0.2.x`, `2001:db8::1`, `fd00::1`, `02:00:00:00:00:01`. Ne jamais contourner le garde par `--no-verify`.
