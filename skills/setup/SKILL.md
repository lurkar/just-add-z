---
name: setup
description: Set up Just Add Z with a person and explain how it works. Use this whenever the person is new to Just Add Z or asks to set up, configure, update or remove it; asks what it needs, what it costs, what the free engines or Tripo are, or how to connect Tripo; when /3d or the studio tool (mcp__just-add-z__studio) does not start, or a step answers that an engine is not set up, that the Tripo key is missing or that Llama 3 needs access; and when a tool answer says the setup questions were not answered yet. Use it even when the person only asks "how do I start?" or "why did nothing happen?".
---

# Set up Just Add Z with a person

Most people who install this mod have never set up a local AI model, and many do not know what
their graphics card can run. A setup that goes wrong costs them a 20 to 86 GB download that does
nothing, or a paid Tripo step they did not expect. Your job here is to find out what their PC can
do, explain the choices in plain words, and let them decide. Nothing downloads and nothing is paid
for without their yes.

## What to tell a new person

Say this in your own words, short:

- Just Add Z is a 3D workspace in a window of its own. They type `/3d` to open it, and you can work
  in it for them: models from pictures, bones, animations, skill effects, exports for game engines.
- It works at once without any download: it opens their files, fits Mixamo animations, makes
  effect sheets and exports. Cubi, a starter robot, is there to try things on.
- Making a model from a picture, bones, or a motion from words needs an AI engine. There are two
  kinds, and they can use both:
  - **Free engines on their PC.** Large downloads, and they need an NVIDIA graphics card. On an AMD
    card, models from one picture and pictures from words run too, more slowly (see "AMD cards"
    below). They do not run on Intel cards.
  - **Tripo, a paid cloud service.** Works on any PC. Costs credits per step.

## The short way: they type /3d

The first `/3d` asks the setup questions in dialogs, then opens the studio. `/3d setup` asks them
again at any time. Tell the person to type it; you cannot type it for them. If they would rather
talk it through with you, use "Going through the questions in the chat" below.

| Question | What it decides | What to say when they ask you |
| --- | --- | --- |
| **Engines** (local AI) | Which free engines to download: models and bones, motions from words, effect videos, pictures from words. | Check their PC first (next section). "None" is a fine answer: everything else still works. On an AMD card it offers the AMD engines instead; on an Intel card it is not asked, and the Tripo question opens with why. |
| **Download** | A yes or no to the total size, after they saw each licence. | It runs in the background. They can keep working. |
| **Tripo** | No Tripo, Tripo's connector, or an API key in the studio. | See "Tripo, two ways" below. |
| **Exports** | Whether finished exports are also copied into a folder of theirs, such as a game's models folder. | Off unless they pick one. Nothing of theirs is ever overwritten. |
| **Codex** | Only for people who have Codex: whether to be asked, after a Codex picture job, if the pictures should become models or effects. | `/3d watch on` or `off` changes it later. |

## What their PC can run: check before you recommend

Ask the studio, do not guess:

- `engine_status` answers with `graphics_card` (the NVIDIA card's name and memory; or which card
  the PC has instead, AMD or Intel; or that an NVIDIA card is there without its driver), `free` (which engines are set up), `downloads` (each part's size and licence) and
  `folder` (where engines go).
- Free disk space on that folder's drive, in PowerShell: `Get-PSDrive C | Select-Object Free`
  (use the drive letter of `folder`). All engines together are about 86 GB.

Then recommend:

| Their PC | Say |
| --- | --- |
| NVIDIA card with 16 GB or more | Start with "Models and bones" (about 32 GB with ComfyUI, which runs them). Add motions from words (20.5 GB) when they want to describe a motion instead of picking one on Mixamo. |
| NVIDIA card with less than 16 GB | Bones (SkinTokens) need 16 GB or more, so do not promise them. Say plainly that you do not know whether the model engines fit their card, and that the sure routes are Mixamo for bones (a free website) and Tripo for models. |
| AMD card (Radeon) where `graphics_card` says AMD (Vulkan) | See "AMD cards" below. |
| AMD card where `graphics_card` does not mention Vulkan, Intel card (Arc, a laptop's built-in graphics), or no card found | The free engines will not run: they are built on CUDA, which only NVIDIA cards have. Say so plainly and do not start a download, even if they ask to try: it is tens of GB that cannot run. The studio itself works on any card: opening files, Mixamo animations, creature motions, effect sheets, exports. For AI models and bones, Tripo; Mixamo adds bones and animations for free. |
| An NVIDIA card whose driver "does not answer" | The card is there, but NVIDIA's driver is missing or broken. They install it from nvidia.com/drivers and restart the PC; then `/3d setup` offers the engines. |
| Little free disk | One part at a time. A part can be added later from the studio's toolbox or by asking you. |

Motions from words also use Llama 3, which takes about 17 GB of graphics memory, or runs slower on
the processor when the card has less.

## On a Mac (beta)

The studio runs on a Mac, but the free engines do not: they are Windows builds for NVIDIA cards.
`engine_status` says so in `graphics_card` and `note`, the setup questions leave the engine
downloads out, and `engine_setup` refuses, so never offer a download there.

- **What works:** the person's own model files (.glb, .fbx, .obj), Mixamo animations, creature
  motions, the motion check, effect sheets from the presets, and exports.
- **Models and bones from pictures:** Tripo, the paid cloud choice, with their yes to each price.
  For bones alone, Mixamo is a free website.
- **What it needs:** Python 3 as `python3` (from python.org, or `xcode-select --install` in
  Terminal), and Chrome or Edge in the Applications folder: the studio then opens in a window
  of its own. Without them it opens as a tab in Safari, which on the test Mac often could not
  save pictures or exports (the studio then answers "This browser gave back an empty file", or
  a motion check comes with `no_pictures`): tell the person to install Chrome or Edge. Free
  disk space, in Terminal: `df -h ~`.
- **The window:** `/3d` does not bring an open studio window to the front on a Mac. Tell the
  person to click it in the Dock.
- **It is new there:** tested on a cloud Mac (Apple chip, in Chrome), not yet by people on
  their own Macs. When something fails on a Mac, read
  `server.log` (see "When something does not start"), say plainly what failed, and suggest they
  report it at https://github.com/lurkar/just-add-z/issues.

## Going through the questions in the chat

Use this when the person asks you to set things up, or when a tool answer says the setup questions
were not answered. Ask one thing at a time, in plain words, and do what they answer:

1. **Engines.** Tell them what `engine_status` found, recommend from the table above, and ask
   which parts they want. Parts: `3d` (models), `rig` (bones), `motion`, `video`, `pictures`. On an
   AMD card: `3d`, `pixal3d` and `pictures` (`engine_status` lists what this PC offers).
2. **The download.** Call `engine_setup {parts: [...]}` without `approved`. It answers with the
   total size, each licence, the folder, and a warning if the card is missing or too small. Put
   all of that in front of the person. Only on their yes, call it again with `approved: true`.
   The Just Add Z pane and the studio's toolbox show the progress.
3. **Tripo.** Ask whether they want it, and which way (below).
4. **Exports.** Ask whether finished exports should also be copied into a folder of theirs.
   `copy_folder {dir: "<full path>"}` sets it, `copy_folder {dir: ""}` turns it off.

The answer to a download or a paid step is theirs each time. An earlier yes does not cover the
next one.

## AMD cards

When `engine_status` says the card is AMD with Vulkan, the studio runs what already has a Vulkan
version: TRELLIS.2 and Pixal3D in trellis.cpp (models from one picture) and FLUX.2 klein in
stable-diffusion.cpp (pictures from words). Say plainly what that means:

- It is slow: a model takes about 30 minutes at Draft, 45 at Standard and 50 at High on an 8 GB card, with the
  graphics card busy. One picture only, no four views.
- TRELLIS.2 (`trellis`) is the model engine to use there, and the studio's default on AMD.
  Pixal3D is experimental on AMD: its camera estimate step (MoGe) is not ported to trellis.cpp
  yet, so shapes can come out rotated or split. Offer it only as a second try, and say so.
- Pixal3D has no Draft on AMD: trellis.cpp has no Draft texture model for it, so a Draft came out
  without colours and with over a million triangles. The studio offers Pixal3D at Standard and High
  only there (also untested on AMD hardware so far), and `set_engine` refuses Pixal3D with Draft.
  For a quick first try on AMD, use TRELLIS.2 at Draft.
- Card size: tested on 8 GB. With 6 to 8 GB, recommend Draft only (6 GB is borderline). Under 6 GB
  the engines are not recommended; say so before any download. `graphics_card` gives the size.
- If an AMD card shows no Vulkan driver, the engines are not offered: they install the latest AMD
  Software: Adrenalin Edition driver from amd.com/support, restart the PC, then `/3d setup`.
- Parts: `3d` (trellis.cpp and TRELLIS.2, 16.4 GB), `pixal3d` (11 GB more, needs `3d`),
  `pictures` (5.3 GB). Ask with `engine_setup` as for any download.
- If they already have trellis.cpp, ask for its folder (the one with `trellis-server.exe`, or the
  folder above it, with a `models` folder of the TRELLIS.2 GGUF files) and call
  `engine_setup {trellis_dir: "<folder>"}`. Nothing downloads; the studio uses it in place and never
  writes into it.
- Bones, motions from words and effect videos do not run on AMD yet. For bones and animations,
  Mixamo: the Rig tab's Mixamo choice explains the upload, and a rigged FBX dropped on the studio
  comes back in. `suggest` offers Mixamo animations that fit. Tripo also works on any PC.

## Tripo, two ways

Tripo is a company's paid service. Both ways cost the person money, from two different balances,
so say which one a step will use.

| | Connector | API key |
| --- | --- | --- |
| Who calls Tripo | You, with Tripo's tools (`mcp__tripo__…`) | The studio itself (its `generate`, `rig`, `pipeline` commands) |
| Whose credits | Their Tripo Studio account, the same balance as Tripo's website | A separate balance on Tripo's developer platform |
| Sign-in | Once, in the browser. No key. | They paste a key into the studio |
| Good for | People who already pay for Tripo Studio | One-click steps in the studio's own toolbox, and the pipeline |

**Connecting the connector.** These are the commands from Tripo's guide
(https://www.tripo3d.ai/product-doc/studio/mcp/mcp-guide, read 6 December 2026; check it if they
fail):

```
claude mcp add --transport http --scope user tripo https://msapi.tripo3d.ai/mcp
claude mcp login tripo
```

The first adds the connection, the second opens the browser, where the person signs in to Tripo
and allows access. Run them only when the person asks you to connect Tripo; the sign-in is theirs.
If a connection named `tripo` already exists, only the second is needed. Tripo's tools appear in a
new chat, not in the one that was open.

**Working with the connector.** The studio does not know about it. You make the model with
Tripo's tools, then bring the file into the studio:

1. Tell the person what you are about to make and that it costs Tripo credits. Wait for a yes.
   Each Tripo step is a separate charge, so ask again before the next one.
2. Make the model, wait for the task to finish, then ask Tripo for the model's file address and
   download it to a file on this PC.
3. `load {path}` opens it in the studio. Tripo's models often face sideways: take a screenshot,
   and use `face {deg: -90}` (or 90, or 180) until the character faces the front.
4. From here the studio's free tools do the rest: `decimate` and `textures` to make it
   game-ready, `rig` for bones (free with SkinTokens, or Tripo's own rig), animations, `export`.

A file Tripo made carries a label that says so. The studio keeps it in every export, as Tripo's
terms require. Never remove it.

**The API key.** In the studio: Model tab, Engine: Tripo. A "Get a key" button opens Tripo's
developer site; they paste the key into the box and press Save key. The key is never typed into
the chat, and you never ask for it, read it or type it. `balance` shows what is left. A paid step
through the studio answers with its price first and runs only with `approved: true`, after their
yes.

## Motions from words: the Llama 3 step

NVIDIA Kimodo reads the words with Meta's Llama 3, and Meta gives access by hand:

1. The person asks for access on https://huggingface.co/meta-llama/Meta-Llama-3-8B-Instruct
   (a free Hugging Face account; the answer can take a while).
2. They sign in on this PC themselves, in a terminal: `hf auth login`. Never ask for, read or
   type their token.
3. `engine_setup {parts: ["motion"]}` then finishes the download, on their yes.

Until then, `suggest` offers Mixamo animations that fit their character, for free.

## Check that it works

Before you tell the person they are set up, see it for yourself:

1. `get_state` answers, and shows Cubi with its three animations.
2. `engine_status` lists what they chose as set up (`free`), or a download still running
   (`setup`).
3. One real step of the kind they came for: with a model engine, a model from a picture of
   theirs; with only the studio, `play` an animation and `export {format: "glb"}`. Read a
   screenshot before you say it worked.

Then give them two or three things to say next, in their own terms: "make a model from this
picture", "add a walk", "export it for Godot".

## When something does not start

| What they see | Likely cause | What to do |
| --- | --- | --- |
| "Python could not start Just Add Z" or "did not start" | Python 3 is missing, or not on the PATH | They install it from python.org and tick "Add python.exe to PATH". `python --version` should answer. On a Mac: python.org or `xcode-select --install`, and `python3 --version` should answer. Then `/3d`. |
| "its window did not connect" | No Chrome or Edge window opened | Open http://localhost:8765 in Chrome or Edge. |
| The studio opens, then a step says an engine "is not set up yet" | That engine was not downloaded, or its download is still running | `engine_status`. Offer the download (with their yes) or the route that needs none. |
| A download stopped | Disk full, connection lost, or an access problem | The toolbox says why ("The last try stopped: …"); `setup.log` in the engines folder has the detail. Fix the cause, then start it again. |
| "Kimodo needs Llama 3" | The Llama 3 step above is not done | Walk them through it. |
| A step fails for lack of graphics memory | Another program holds the card (a game, another AI tool) | Close it and try again. One job runs at a time. |
| "This window still runs the studio as it was before an update" | The mod was updated while the window was open | They press Reload in the studio window. |
| "Add your Tripo API key first" | Tripo is chosen as the engine and no key is saved | The API key steps above, or `set_engine` back to a free engine. |
| Tripo's tools are missing after connecting | The chat was open before the connection | A new chat. If still missing, `claude mcp login tripo` again. |

When none of these fits, read the last lines of `server.log` in the mod's data folder (the
`data` path that http://127.0.0.1:8765/api/health reports) and say what you found, not a guess.

## Where things are, updating, removing

- **Engines:** `C:\3DStudio` unless the person set `STUDIO_ENGINES_DIR`. `engine_status` shows it.
- **Their files** (pictures and models they dropped, exports, settings, the Tripo key): the mod's
  data folder, which survives updates. Exports are also copied to their own folder if they chose
  one.
- **Update:** `claude plugin update just-add-z` in a terminal, or the Plugins screen in the app.
  An open studio window then offers a Reload button.
- **Remove:** `claude plugin uninstall just-add-z`. The engines folder is not touched: deleting it
  frees the disk space, and that is the person's decision. Ask before you delete anything.

## What you never do

- Ask for, read or type a Tripo key or a Hugging Face token.
- Call `engine_setup` with `approved: true`, or run any paid Tripo step, without a yes to that
  very download or step.
- Tell the person an engine will run on their card when you have not checked the card.
- Say they are set up before you saw the studio answer.
