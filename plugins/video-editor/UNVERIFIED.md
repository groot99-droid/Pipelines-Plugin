# Not verified yet, and deferred work

Kept here so it can be surfaced later. This list is the maintained one; the standalone Video-Editor repository,
a secondary copy, carried an earlier version of it as its issue 4. Nothing here blocks use. Each item is something that was **not verified** or **deliberately deferred**.

## `ve publish`: first live run checklist
No platform was ever run against a real account. Request shapes were checked against the official docs, a fake
network, and a local HTTP server. Check these on first real use, one platform at a time, starting with Bluesky or
Mastodon. Run `ve publish plan` first; it sends nothing.

**Bluesky**
- [ ] Service-auth audience and method for video upload. The code uses `aud=did:web:<user's PDS host>` and
      `lxm=com.atproto.repo.uploadBlob` (taken from Bluesky's own client; the lexicons do not state it).
- [ ] `app.bsky.video.uploadVideo` is called with `did` and `name` query params; the lexicon lists none, so
      confirm they are accepted or ignored.
- [ ] Max video duration is unknown (lexicon: 300 MB, mp4). The 300-grapheme limit is a warning only.
- The app.bsky lexicons live in `bluesky-social/social-app/lexicons`, not in `atproto`.

**LinkedIn**
- [ ] Is `userinfo.sub` the id used in `urn:li:person:<id>`? Override with `VE_LINKEDIN_PERSON_ID` if not.
- [ ] Does the app accept `http://127.0.0.1` as a redirect? Otherwise use `ve publish init linkedin --manual`.
- [ ] `Linkedin-Version` is pinned to `202610`; versions are sunset on a schedule (override with
      `VE_LINKEDIN_VERSION`). Tokens last 60 days and self-serve apps get no refresh token.
- [ ] Whether a post must wait for the video status `AVAILABLE` (the code waits, then proceeds on timeout).
- No draft state exists for API posts; "draft" here means connections-only visibility.

**TikTok**
- [ ] Scope separator (the code uses a comma), authorize-URL parameters, and whether the redirect may be
      localhost (`--manual` fallback). PKCE is off (documented for mobile/desktop apps only).
- [ ] Inbox ("Upload") mode documents no caption field, so the caption is not sent; the CLI prints it.
- [ ] Public Direct Post needs `video.publish` and, for non-private posts, an audited app.

**Instagram Reels**
- [ ] Resumable upload is documented for "Facebook Login for Business" only; the alternative is hosting the file
      and setting `VE_INSTAGRAM_VIDEO_URL`.
- [ ] The docs advise polling the container once a minute for up to 5 minutes; large files may need longer (the
      error names the container id).
- [ ] The publishing cap is stated as 50 and as 100 per 24 h on different Meta pages.
- [ ] Token and user id are supplied by hand; the 60-day token refresh and the Meta login flow are not automated.

**X**
- [ ] Whether media-upload calls are billed (only post creation is priced: about $0.015, $0.20 with a URL).
- [ ] The OAuth token exchange for public vs confidential apps; the 280-character limit is a warning only; video
      duration and size caps depend on Premium status.

**YouTube**
- [ ] What counts as a Short (the developer docs do not say; the code uses vertical or square and 3 minutes or
      less as a hint).
- [ ] Refresh-token lifetime for apps in test mode (not confirmed on the pages read).
- Official docs say unverified API projects are **not** forced private; 1 quota unit per upload, 100 per day by default.

**Mastodon**
- [ ] Scopes needed (`write:media`, `write:statuses`); the settings menu path for creating a token varies by version.

## Optional backends: not tested
- [ ] whisperX **speaker diarization** (needs a Hugging Face token and accepting the pyannote terms). Only the
      plumbing is unit-tested.
- [ ] Real footage and real human speech (everything ran on synthetic fixtures). whisperX word starts were about
      41 ms from true onsets vs about 112 ms for faster-whisper on one synthetic clip: re-measure.
- [ ] GPU paths; the Manim engine, and Remotion beyond this plugin's own small template.
- [ ] whisperX needs NLTK `punkt_tab` once (the build sandbox blocked the download).
- [ ] Remotion is not open source: free for individuals, for-profit organisations of up to 3 people and
      non-profits; others need a company licence.

## Known limits
- Local Whisper normalizes fillers ("um", "uh"), so filler removal is best-effort.
- Speaker-follow reframing needs a static camera and two hand-placed face regions, unless a diarized transcript is used.

## Deferred ideas
- [ ] More `ve publish` platforms: Pinterest, Reddit, Facebook Pages (APIs exist). Hacker News has no posting API.
- [ ] Automate Instagram/Meta token handling; remind before LinkedIn's 60-day expiry.
- [ ] Let `ve publish` read its credentials from the repo's key helper convention (`docs/setup_keys.py`) instead of
      only the OS keyring and `VE_*` variables. It was left separate on purpose: that helper writes a file.
- [x] Which copy is maintained: the owner decided this plugin is, and the standalone Video-Editor repository is a
      secondary copy. Whether to archive that repository is still the owner's call.

## `ve vocal`: checked by numbers and pictures only, on a synthetic voice
Run on a synthetic voice (additive harmonics through vowel formants, sung up to 30 cents off A minor, with
sibilants, breaths, a 60 Hz hum and a noise floor) through all three presets. The hum falls by more than 12 dB,
the de-esser takes the loudest 5-9 kHz frames down by 7-9 dB after the air boost, the hard tune takes the median
error from about 23 cents to 0, the result sits under -1 dBTP with nothing clipped, loudness agrees with ffmpeg's
ebur128 within 0.1 LU, and the same chain gives the same bytes. Not yet checked:
- [ ] On a real singer's take: the gate threshold and `level_db` staging on a quiet or noisy phone recording, the
      de-esser's threshold on real sibilants, and the noise reduction's artefacts.
- [ ] By ear: every preset, the WORLD formant doubles and harmonies, the exciter and crunch.
- [ ] Throws need a gap of 250 ms or more between phrases (found below 3 kHz); a breathless take gets none.
- [ ] The synthetic voice's saturation stage raised the 5-9 kHz band after de-essing until `tone_hz` was added to
      the presets; a chain without it can end brighter than the de-esser left it (the checks show it).
- Deferred: a look-ahead de-esser, sidechain EQ, multi-band compression, automation over time.

## `ve resound`: checked by numbers and pictures only
Run on five real sound effects (a bell, crickets by water, a drum hit, a long distorted texture, a cat): every way
of breaking, every op, both auto modes and a kit through `ve compose --kit`. Renders are byte-identical when
repeated, nothing clips (a crushed sound's true peak can sit above its sample peak: normalise it to -3 dB),
and the before/after spectrograms show what each op was meant to do. Not yet checked:
- [ ] By ear: every op's artefacts (PaulStretch's smeared edges, crushed aliasing, the WORLD envelope swaps on
      non-voice material), and whether the auto modes' choices are musically useful.
- [ ] `match` on a large corpus: the cost matrix is target steps x units in memory (fine for minutes of corpus,
      not for hours), and its features follow brightness and level, not pitch or harmonic lines.
- [ ] The `stem:<name>` layers through real Demucs (the code path is shared with `ve separate`; no test runs it).
- [ ] A pitched kit slot from an inharmonic sound (a bell): YIN's root is a guess; give the root instead.
- Deferred: multichannel sources (everything is mono), cut-list editing in a GUI, MIDI-driven placement.

## `ve mix`: checked by numbers and pictures only, on synthetic stems
On a synthetic beat and a synthetic vocal, the master lands within 0.3 LU of -9 and -14 LUFS with the true peak
under -1 dBTP and nothing clipped, numpy's loudness agrees with ffmpeg's ebur128 within 0.1 LU, and the beat
ducks only while the vocal sings. Not yet checked:
- [ ] By ear: the duck's depth and release on a real vocal, the bus compressor's glue, and how a -9 LUFS master
      sounds when the limiter takes 6 dB or more (the report warns above 8 dB; the scope shows where).
- [ ] Real stems with long reverb tails or a dense vocal (the duck works from the vocal's level, so a vocal with
      no gaps keeps the beat ducked throughout).
- [ ] A streaming platform's own loudness normalisation of a master made here.
- Deferred: per-stem EQ and effects sends, automation, multiband compression, a mid/side stage, dither.

## `ve compose`: not yet heard by anyone
The checks (null test -89 dB, peak -1 dBFS, -12 to -14 LUFS, lead 100% on the key's notes, byte-identical
re-render) pass on every style, and the pictures look as intended. Not yet checked:
- [ ] By ear: the balance between parts, the synth timbres (the rock "power" chords are a saw with a fifth and
      soft clipping, not a guitar), the reverb, and whether the generated melodies are worth keeping.
- [ ] `song.mid` opened in a DAW (it reads back with a test parser and follows the format; no DAW has opened it).
- [ ] `--style hyperpop` by ear: the 808's slide and drive, the hat rolls, the supersaw width, and whether the
      kick sidechain (threshold -18 dB, ratio 2, release 60 ms) pumps musically or just dips.
- [ ] `--kit` by ear: the balance of sampled slots against each other (each is normalised, then given the
      synth's part gains), and resampling far from the root (a sample played two octaves up is a quarter as long).
- Deferred: 3/4 and other metres, more than one chord per bar, key changes, a vocal or vocal-like lead,
  rendering the MIDI with a SoundFont when one is installed.

## `ve tune`: not yet heard on a real singer
Tested on synthetic sung vowels (formant-shaped harmonics, detuned and with vibrato), on espeak-ng speech, and on
a synthetic song through real Demucs (htdemucs, CPU): the numbers and pitch pictures come out as intended. Not
yet checked:
- [ ] A real sung vocal, by ear. One phone take (a cappella, 11.7 s) has been run: numbers, pictures and levels
      as intended, but nobody had listened yet when this was written. Check WORLD artefacts on breathy, belted
      or very high notes, faint clicks at hard note switches (seen as thin vertical lines in the spectrogram),
      and whether 60 ms is the right default retune speed.
- [ ] `--key auto` on real songs (Krumhansl-Kessler profiles from the vocal alone confuse relative keys:
      C major and A minor share notes).
- [ ] Demucs bleed (backing left in the vocal stem) dragging the pitch tracker, on a dense mix.
- [ ] Polyphonic material (harmonies, doubled vocals): the tracker follows one pitch only.
- Deferred: following a MIDI melody instead of a scale, formant shift, real-time use, and a Demucs recipe for a
  rented GPU (the vast plugin) for long songs.

