# Just Add Z

A picture is flat: add the Z axis and it becomes 3D. Just Add Z is a plugin for Claude Code: a local 3D workspace that Claude drives from the chat. Type `/3d` and the studio opens in a window of its own: turn pictures into a game character, give it bones, add animations, build skill effects and export files ready for a game engine. The free engines run on your own PC. Tripo, a paid cloud service, is optional.

![A flat picture of a robot gains the Z axis and becomes Cubi, the 3D starter robot of Just Add Z](docs/hero.webp)

This is an independent project. It is not affiliated with or endorsed by Anthropic.

## The tour, in 80 seconds

https://github.com/user-attachments/assets/58b11b70-cf7e-4d1d-b4b2-9f2a4e5dfbad

## The explainer, in 4 minutes

[Watch it on YouTube](https://youtu.be/5ArPamtc8A0): how each step works, from a picture to a game-ready file, and why it helps.

## Try it in your browser

[Open the demo](https://justaddz.com/studio/?demo): the studio with Cubi, and nothing to install. Open your own model (.glb, .fbx, .obj), drop Mixamo animations on it, build skill effects and export, all inside the page: your files stay in your browser. The AI engines (models from pictures, bones, motions from words) are not in the demo; they run on your own PC after the install below.

## A look at the studio

| | |
| --- | --- |
| ![The studio window with Cubi waving](docs/screen-studio.jpg) | ![Four views of a soldier and the 3D model made from them](docs/screen-model.jpg) |
| **It opens with Cubi.** Type `/3d` and the studio starts with a robot to try things on. | **Pictures in, a model out.** Four views of one figure become a textured model on your own graphics card. |
| ![The model with its new bones shown](docs/screen-bones.jpg) | ![A skeleton walking, made from a sentence](docs/screen-motion.jpg) |
| **Bones in about a minute.** With Mixamo bone names, so Mixamo animations fit. | **A motion from a sentence.** "A slow heavy walk, arms hanging at the sides", fitted to the body. |
| ![A mage casting a fire spell over a rune circle](docs/screen-effects.jpg) | ![The Export tab with a finished FBX file](docs/screen-export.jpg) |
| **Skill effects.** Layers of flipbook sheets, timed to the cast animation. | **Game-ready export.** GLB, FBX or USDZ, with the animations. |

Cubi, the skeleton and the fire mage were made with Tripo AI; the soldier was made in the studio with Pixal3D.

## A look at the mesh

![Cubi with its wireframe, its UV layout on the texture, and its numbers](docs/screen-inspect.jpg)

Three buttons above the 3D view show what a model is made of. **Edges** draws the wireframe over the model. **UVs** shows the flat UV layout on its texture. **Stats** lists the numbers: triangles, vertices, materials, every texture and its size, bones and animations. Claude can look too: ask "inspect the mesh" and it gets this picture with the numbers.

## What it does

- **Models from pictures.** One picture, or front, side and back views of one figure, becomes a textured 3D model (Pixal3D or TRELLIS.2, free; or Tripo, paid).
- **Bones.** SkinTokens rigs a two-armed, two-legged body with Mixamo bone names, so Mixamo animations fit it.
- **Animations.** Drop a Mixamo `.fbx` or a motion-capture `.bvh` on a rigged character, or describe a motion in words ("a tired zombie walk") and NVIDIA Kimodo makes it. Each motion is fitted to the character's own body: feet flat on the floor and clear of each other, hands kept out of the hips, legs and chest. Spiders and other many-legged creatures get walk, idle, bite and spit motions made in code.
- **A check before you see it.** Claude measures every frame of a motion on your character (a hand or wrist inside the body, a foot tilted, floating or under the floor, feet through each other, a cape, long coat or tail through a leg), draws the frames worth looking at, and holds the motion against what you asked for. A skill that comes with the plugin, `check-work`, has Claude do this before it shows, exports or films a character.
- **Skill effects.** Flipbook sprite sheets from 18 presets, previewed on the character. Wan 2.2 can turn a frame into a short effect video.
- **Game-ready export.** Fewer polygons, smaller textures, root motion removed; GLB, FBX or USDZ.
- **Claude in the loop.** A pane beside the chat shows what the studio is doing, and Claude can run every step for you: "make a model from this picture", "add a walk", "export it for Godot".
- **Help getting started.** A second skill, `setup`, has Claude check what your PC can run, explain the engines and Tripo in plain words, and sort out a start that fails.

## What you need

- Windows 10 or 11 and Claude Code (terminal or desktop app). On a Mac the studio runs too, as a beta and without the free engines: see the last point.
- Python 3 that runs as `python` or `py -3` (from [python.org](https://www.python.org/downloads/)); on a Mac, as `python3`. The engines bring their own Python.
- Chrome or Microsoft Edge: the studio opens in an app window of one of them.
- The studio itself runs on any graphics card: NVIDIA, AMD or Intel.
- For the free engines: an NVIDIA graphics card and disk space, about 86 GB for all of them or less for the parts you pick. Bones need 16 GB of graphics memory or more. Llama 3, which reads the words for motions, uses about 17 GB of it, or runs slower on the processor when there is less.
- An AMD card? Models from one picture (TRELLIS.2, with Pixal3D as an experimental extra) and pictures from words run on it through Vulkan, more slowly: see [AMD graphics cards](#amd-graphics-cards). Bones, motions from words and effect videos do not run on AMD yet.
- An Intel card, or no big graphics card? The free engines do not run on those. Tripo makes models and bones in the cloud, for a fee, and everything else in the studio works.
- **A Mac (beta).** The studio itself runs on macOS: your own model files, Mixamo animations, creature motions, the motion check, effect sheets from the presets and exports. The free engines do not run on a Mac, because they need a Windows PC with an NVIDIA card, so the studio does not offer them there and downloads nothing. Tripo, for a fee, makes models and bones. Use Chrome or Edge: in Safari the studio opens, but on the test Mac it often could not save pictures or exports. The Mac version is new. It is tested on a cloud Mac with an Apple chip, in Chrome, but not yet by people on their own Macs: please [open an issue](https://github.com/lurkar/just-add-z/issues) if something breaks.

## Install

In Claude Code:

```
/plugin install just-add-z --marketplace lurkar/just-add-z
```

Answer `y` to add the marketplace, then pick where to install it. From a terminal: `claude plugin install just-add-z --marketplace lurkar/just-add-z`. In the desktop app: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `lurkar/just-add-z`, then **Add plugin**.

Then start a new chat and type `/3d`.

## First run

Installing downloads only the plugin itself, about 10 MB. The studio works at once: it opens your files, fits Mixamo animations, makes effect sheets and exports, and a starter robot, Cubi, is there to try things on. The AI engines are a separate choice, and the first `/3d` asks you about them, in about a minute. Nothing downloads and nothing is paid for without your yes.

1. **Local AI (free engines).** Which to download to your PC: models and bones, motions from words, effect videos, pictures from words. The question names your graphics card and warns you if it is too small for bones. "None" is a fine answer. On a PC with an AMD card it offers the engines that run there through Vulkan; on an Intel card no downloads are offered, and you are told why.
2. **The download.** The total size and each engine's licence, then a yes or no. It runs in the background while you keep working.
3. **Tripo (paid, optional).** Not at all, through Tripo's connector, or with an API key. See [Tripo, two ways](#tripo-two-ways).
4. **Exports.** Whether finished exports should also be copied into a folder of yours, such as your game's models folder. Off unless you pick one.
5. **Codex.** Only when Codex is on your PC: whether to be asked, after a Codex job makes pictures, if you want them as 3D models.

`/3d setup` asks them again, and each engine can also be added later from the studio's toolbox.

Not sure what to answer? Ask Claude: "help me set up Just Add Z". The plugin comes with a `setup` skill: Claude checks what your PC can run, explains each choice, and goes through the questions with you in the chat.

### Which answers fit your PC

| Your PC | A good start |
| --- | --- |
| NVIDIA card with 16 GB of memory or more | "Models and bones" (about 32 GB). Add motions from words later if you want them. |
| NVIDIA card with less than 16 GB | Bones will not run on it. Use Mixamo (a free website) for bones and animations, and Tripo for models if the model engines do not fit your card. |
| AMD card | "3D models" (16.4 GB), with Pixal3D (11 GB more, experimental on AMD) if you want a second model maker, and "Pictures from words" (5.3 GB). Already have trellis.cpp? Type its folder instead, and nothing downloads. Mixamo (a free website) for bones and animations. |
| Intel card, or no separate graphics card | The free engines do not run on it, so the setup does not offer them. Tripo makes models and bones in the cloud, Mixamo adds bones and animations for free, and the rest of the studio works as it is. |
| NVIDIA card, but the setup says its driver does not answer | Install NVIDIA's driver from [nvidia.com/drivers](https://www.nvidia.com/drivers), restart the PC, then type `/3d setup`. |

These are the careful answers. What each engine used in a test on an 8, 12, 16 and 24 GB card is in [What runs on which graphics card](#what-runs-on-which-graphics-card).

### Tripo, two ways

[Tripo](https://www.tripo3d.ai) is a paid cloud service that makes models and bones on any PC. You can use it in two ways, and they draw on two different balances:

| | Connector | API key |
| --- | --- | --- |
| How it works | Claude works in your Tripo Studio account with Tripo's own tools, then brings the model into the studio | The studio calls Tripo by itself, from its Model and Rig tabs |
| What it spends | Your Tripo Studio credits, the same balance as Tripo's website | A separate balance on Tripo's developer platform |
| Sign-in | Once, in the browser. No key. | You paste your key into the studio's Model tab, never into the chat |

To connect the connector, run the two commands from [Tripo's guide](https://www.tripo3d.ai/product-doc/studio/mcp/mcp-guide) in a terminal, then start a new chat:

```
claude mcp add --transport http --scope user tripo https://msapi.tripo3d.ai/mcp
claude mcp login tripo
```

The second opens your browser, where you sign in to Tripo and allow access. Either way, Claude tells you what a step costs and asks before it runs. Tripo's guide was read on 6 December 2026 and can change.

## What runs on which graphics card

How much graphics memory each free engine used, measured on 8 December 2026. Each cell says whether the engine ran, how long one run took (loading the engine included) and the most graphics memory it held.

| Step and engine | 8 GB card | 12 GB card | 16 GB card | 24 GB card | RX 6600, 8 GB (AMD, Vulkan) |
| --- | --- | --- | --- | --- | --- |
| 3D model, Pixal3D, one picture | ran: 33 s, 6.0 GB | ran: 33 s, 9.9 GB | ran: 46 s, 12.1 GB | ran: 29 to 32 s, 10.0 to 12.1 GB | untested |
| 3D model, Pixal3D, four views | ran: 47 s, 6.1 GB | ran: 64 s, 10.0 GB | ran: 75 s, 11.9 GB | ran: 42 s, 9.8 to 11.8 GB | not on AMD: the front picture is used |
| 3D model, Pixal3D, draft detail | ran: 39 s, 6.1 GB | ran: 24 s, 10.1 GB | ran: 81 s, 12.4 GB | ran: 24 s, 10.0 to 11.4 GB | ran: 26 min 43 s, 2.7 GB, shape only (no longer offered on AMD) |
| 3D model, TRELLIS.2, one picture | ran: 80 s, 6.2 GB | ran: 33 s, 10.1 GB | ran: 81 s, 11.2 GB | ran: 30 s, 9.3 to 11.2 GB | ran: 45 min 16 s, 2.7 GB |
| Bones, SkinTokens | ran: 66 s, 4.6 GB | ran: 66 s, 4.9 GB | ran: 93 s, 4.6 GB | ran: 71 to 99 s, 4.5 to 4.6 GB | not on AMD (needs CUDA) |
| Motion from words, Kimodo | ran: 25 s, 1.7 GB (Llama 3 on the processor) | ran: 26 s, 1.8 GB (Llama 3 on the processor) | ran: 57 s, 1.7 GB (Llama 3 on the processor) | ran: 35 to 43 s, 15.8 GB (Llama 3 on the card)<br>or 25 s, 1.7 GB (Llama 3 on the processor) | not on AMD (needs CUDA) |
| Effect video, Wan 2.2, 704 px, 49 frames | ran: 45 s, 6.1 GB, plus 7.1 GB in PC memory | ran: 35 s, 10.0 GB, plus 2.3 GB in PC memory | ran: 48 s, 14.0 GB | ran: 32 to 33 s, 19.6 to 20.9 GB | not on AMD (needs CUDA) |
| Effect video, Wan 2.2, 480 px, 33 frames | ran: 41 s, 6.2 GB, plus 3.5 GB in PC memory | ran: 27 s, 10.2 GB, plus 0.6 GB in PC memory | ran: 90 s, 14.2 GB | ran: 12 s, 19.6 to 20.5 GB | not on AMD (needs CUDA) |
| Picture maker, FLUX.2 klein | untested | untested | untested | untested | ran: 1 min 54 s, 4.2 GB (4B, 1024 x 1024) |

How to read it:

- **The test PC.** NVIDIA RTX 4090 (24 GB), Intel Core i7-13700K, 64 GB of memory, Windows 11. One character picture, one walk of 5 seconds and one effect video, at the studio's own settings. The 24 GB column was measured twice; where the two runs differ, it shows both. Times change from run to run, so read them as rough.
- **The 8, 12 and 16 GB columns are a stand-in, not real cards.** A second program filled the 4090's memory until only as much was free as such a card has beside Windows (its size minus 1.5 GB). A real small card can behave differently, and it often sits in a PC with less memory. Nobody has confirmed these columns on a real card yet.
- **The RX 6600 column is a real AMD card**, measured on 8 and 9 December 2026: RX 6600 (8 GB), Windows 10. On AMD the studio runs other builds of the engines, through Vulkan: [trellis.cpp](https://github.com/pwilkin/trellis.cpp) for models and [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) with the 4B model for pictures. So its times are not comparable with the other columns. One gauntlet picture, one run each, through the studio. The memory is what the engine held; Windows and the screen held about 2 to 3 GB more. TRELLIS.2 at draft detail took 31 min 35 s (2.5 GB) and at high detail 49 min 35 s (2.8 GB). See [AMD graphics cards](#amd-graphics-cards).
- **An engine takes what is free.** ComfyUI, which runs the model and video engines, keeps more on the card when there is room and moves parts into the PC's memory when there is not. So the 24 GB numbers are not what an engine needs: the 8 GB column shows the same run with about 6 GB.
- **"plus … in PC memory".** The card was full, and Windows let the engine use the PC's own memory as well (Windows calls it shared GPU memory). It works, and it is slower. The PC needs that much memory free. On a PC with 16 GB of memory this is untested.
- **Motions from words.** Llama 3 goes on the card when about 19 GB of it is free. With less, the studio runs Llama 3 on the processor by itself, and the card then holds under 2 GB. How much of the PC's memory that takes was not measured.
- **Bones.** SkinTokens' own README asks for a card with at least 14 GB (the copy that comes with the engine, read on 8 December 2026; [the page](https://github.com/VAST-AI-Research/SkinTokens) can change), and this README says 16 GB or more. In this test it held under 5 GB on every card size, for a character of 200,000 triangles. So bones may well run on a smaller card than the advice says. The advice stays as it is until someone confirms that on a real one.
- **Untested.** Real 8, 12 and 16 GB cards. Cards with less than 8 GB. FLUX.2 klein, the picture maker: it was not installed on the test PC. High detail for models, and videos or motions longer than these.
- **Measure your own PC.** `python studio/tests/measure_memory.py --out <a folder> --picture <a character picture.png>` runs the same test with the engines you have set up, and writes a table like this one. It downloads nothing. Close the studio's engines first.

## Commands

| Command | What it does |
| --- | --- |
| `/3d` | Opens the studio (and starts it) |
| `/3d setup` | Asks the first-run questions again |
| `/3d pane` | Opens the progress pane beside the chat |
| `/3d stop` | Stops the studio |
| `/3d watch on` / `off` | Turns the question after Codex picture jobs on or off |

Or just ask Claude to do something in the studio.

## Questions and answers

**Is it free?**
The plugin is free and open source (MIT), and so are the engines that run on your PC. Tripo is a paid service and is optional. Claude Code itself runs on your own Claude plan.

**Do I need a powerful PC?**
Only for the free engines: they need an NVIDIA graphics card (models and pictures also run, more slowly, on an AMD one), and bones need one with 16 GB of memory or more. Without such a card the studio still does everything that is not AI, and Tripo can do the AI part in the cloud.

**I have an AMD or Intel graphics card. Does it work?**
The studio does: opening and viewing models, Mixamo animations, creature motions, effect sheets and exports run on any card. On an AMD card, models from one picture and pictures from words also run, through Vulkan: see [AMD graphics cards](#amd-graphics-cards). The other free AI engines are built on CUDA, which only NVIDIA cards have, so they do not run on AMD or Intel. The setup sees your card and offers only what runs on it. For bones, use Mixamo (free) or Tripo, which runs in the cloud.

### AMD graphics cards

On an AMD card the studio runs the free engines that already have a Vulkan version, the graphics programming interface AMD cards have:

| What | Engine on AMD | Speed on an RX 6600 (8 GB) |
| --- | --- | --- |
| Models from one picture | TRELLIS.2 in [trellis.cpp](https://github.com/pwilkin/trellis.cpp) (Pixal3D is there too, experimental) | Draft 32 minutes, Standard 45, High 50 |
| Pictures from words | FLUX.2 klein 4B in [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) | about 2 minutes at 1024 by 1024 |
| Bones and animations | Mixamo, a free website: upload the model, download the FBX, drop it in | |

- Only one picture is used: four views are an NVIDIA feature for now.
- TRELLIS.2 is the default on AMD. Pixal3D shows as "Pixal3D (experimental on AMD)": its camera estimate step (MoGe) is not ported to trellis.cpp yet, so shapes can come out rotated or split. In our test (a gauntlet) the Pixal3D Draft came out on its side and in two pieces; TRELLIS.2 kept the shape and the finger gaps at every Detail.
- trellis.cpp simplifies a model to about 150,000 triangles at Draft and 300,000 at Standard and High while it textures it. Pixal3D has no texture model at Draft: in our test a Pixal3D Draft had no colours and kept the full mesh (1,253,064 triangles for the gauntlet), so on AMD the studio offers Pixal3D at Standard and High only. The studio reports the real count of every model. Reduce polygons in the Model tab makes it lighter.

Measured on the RX 6600, one gauntlet picture, each run through the studio:

| Engine and Detail | Time | Peak graphics memory (whole card) | Triangles |
| --- | --- | --- | --- |
| TRELLIS.2 Draft (512) | 31 min 35 s | 5.7 GB | 144,400 |
| TRELLIS.2 Standard (1024, 2K texture) | 45 min 16 s | 4.6 GB | 288,070 |
| TRELLIS.2 High (1024, 4K texture) | 49 min 35 s | 4.7 GB | 280,024 |
| Pixal3D Draft (512, shape only; no longer offered) | 26 min 43 s | 4.6 GB | 1,253,064 |

trellis.cpp itself used 2.5 to 2.8 GB of graphics memory in each run; the rest was Windows and the screen.
- Not available on AMD yet: SkinTokens (bones), Kimodo (motions from words) and Wan 2.2 (effect videos). They need PyTorch on CUDA, and AMD's PyTorch for Windows does not support most Radeon cards.
- Already have trellis.cpp? Tell the setup its folder (or ask Claude), and the studio uses it in place. Pixal3D then goes into the studio's own engines folder, with a copy of the five files it shares with TRELLIS.2 (3.5 GB of disk).
- The whole PC is slow while a model is made, and the card is busy: one engine runs at a time.
- Tested on: RX 6600 8 GB, Windows 10. Should work on AMD cards with 8 GB or more; smaller cards untested. With 6 to 8 GB the studio recommends Draft only (6 GB is borderline); under 6 GB it does not recommend the engines.
- No Vulkan driver? The studio says to install AMD Software: Adrenalin Edition from amd.com/support. If an engine stops (out of graphics memory, a driver reset, a crash) the studio says so in one line.

**How much disk space does it take?**
The plugin itself is under 10 MB. The engines are your choice: bones are 8.7 GB, each other part is 16 to 21 GB, and all of them together are about 86 GB.

**Does anything download or cost money by itself?**
No. Every download shows its size and licences first and waits for your yes. Every paid Tripo step shows its price first and waits for your yes.

**Does anything leave my PC?**
The studio's server listens on your PC only. It goes online to download the engines you chose and, if you use Tripo, to send Tripo the pictures and models for the steps you approved. Your chat with Claude, including the screenshots Claude looks at, works as in any Claude Code session.

**Can I use what I make in a game I sell?**
Each engine has its own licence, listed below; read the ones you use before you ship. For Tripo, its terms decide: see [Tripo](#tripo-optional-paid). This page is not legal advice.

**Do I need Blender, Unity or any other 3D program?**
No. The studio runs in a window of its own and exports GLB, FBX and USDZ files that game engines open.

**What is Mixamo, and do I need it?**
Mixamo is Adobe's free website with an automatic rigger and a library of animations (it needs a free Adobe account). The studio fits its `.fbx` files to your character. It is optional, and a good free route for bones and animations when the engines do not fit your PC.

**Why do motions from words need a Hugging Face account?**
NVIDIA Kimodo reads your words with Meta's Llama 3, and Meta gives access person by person. You ask for it on [the Llama 3 page](https://huggingface.co/meta-llama/Meta-Llama-3-8B-Instruct), then sign in on your PC with `hf auth login` in a terminal. Your token is never typed into the chat.

**How do I add an engine later, or change my answers?**
`/3d setup` asks the questions again. The studio's toolbox also shows a "Download and set up" button wherever an engine is missing, or ask Claude.

**The studio did not open. What now?**
Check that Python 3 runs as `python` or `py -3` in a terminal (`python3` on a Mac) and that Chrome or Edge is installed, then type `/3d` again. Or ask Claude: "why did Just Add Z not start?"

**Does it work on a Mac or on Linux?**
On a Mac: yes, as a beta, and without the free engines. The studio opens your own model files, fits Mixamo animations, makes creature motions and effect sheets from the presets, checks motions and exports. The free engines need a Windows PC with an NVIDIA graphics card, so on a Mac the studio does not offer them and downloads nothing; Tripo, for a fee, can make models and bones there. It needs Python 3 (`python3`) and works best with Chrome or Edge, where the studio opens in a window of its own. Without them it opens as a tab in Safari; on the test Mac, Safari often could not save pictures or exports, and the studio then says so. The Mac version is new: it is tested on a cloud Mac with an Apple chip, in Chrome, not yet by people on their own Macs, so please [say what breaks](https://github.com/lurkar/just-add-z/issues). Linux has not been tested. To try the studio on any system with nothing installed, open the [browser demo](https://justaddz.com/studio/?demo).

**How do I update or remove it?**
`claude plugin update just-add-z` updates it and `claude plugin uninstall just-add-z` removes it. Removing the plugin leaves the engines folder (`C:\3DStudio`) in place: delete it yourself to get the disk space back.

## Questions from users

Asked in the comments when the plugin was announced.

**Why is it not in Claude's plugin store?**
It is not listed there. Just Add Z runs code of its own on your PC (the part that starts the studio and gives Claude its `studio` tool), and the plugin directory has rules of its own for plugins that bring such code. Install it straight from this repository instead:

```
/plugin install just-add-z --marketplace lurkar/just-add-z
```

**Why Llama 3? Can another model read the words?**
No. NVIDIA trained Kimodo with Llama 3 reading the words, so Kimodo only understands what Llama 3 makes of a sentence, and it cannot be replaced. Without Llama 3, skip motions from words: Mixamo animations and motion-capture `.bvh` files need none of it.

**How do creature motions work?**
Walk, idle, bite and spit are made in code from the model's own bones. The studio finds the legs by their shape, whatever the bones are called. So a creature needs bones first: SkinTokens (free) or a Tripo rig (paid) gives them.

**What picture makes a good model? Does it need a T-pose?**
A T-pose is not needed. Show one character standing, facing the front, with the arms a bit away from the body. Front, side and back views of the same figure give the best model.

## Where things are kept

- **Engines:** `C:\3DStudio`. Set the `STUDIO_ENGINES_DIR` environment variable to use another folder.
- **Your files** (dropped pictures and models, exports, the studio's settings and your Tripo key): the data folder Claude Code keeps for this plugin, which survives updates. Finished exports are also copied into your own folder if you chose one.
- On an AMD card: trellis.cpp and stable-diffusion.cpp in the engines folder (`trellis.cpp` and `sd.cpp`), or a trellis.cpp folder of yours. trellis-server listens on this PC only (`127.0.0.1:8190`) while it makes a model, and stops after 15 minutes without use.
- The studio's server listens on this PC only (`127.0.0.1:8765`). It goes online only to download the engines you chose (from GitHub, Hugging Face, PyTorch and PyPI) and, if you use Tripo, to reach Tripo with your key.

## Engines and their licences

Each engine is someone else's project under its own licence. The studio downloads them from their official pages only after you say yes; none of them is included here. The licences below were read on 3 December 2026 (the rows for AMD cards on 8 December 2026) and can change, so check the source before you use what you make commercially.

| Part (download) | Engine | Licence | Source |
| --- | --- | --- | --- |
| 3D models (20.8 GB) | Pixal3D | MIT | [GitHub](https://github.com/TencentARC/Pixal3D), [Hugging Face](https://huggingface.co/TencentARC/Pixal3D) |
| | TRELLIS.2 | MIT | [GitHub](https://github.com/microsoft/TRELLIS.2), [Hugging Face](https://huggingface.co/microsoft/TRELLIS.2-4B) |
| | Meta DINOv3 (reads the picture) | DINOv3 License: use and sharing allowed on its terms; no military, weapons, nuclear or espionage use; trade-control rules apply | [Licence](https://github.com/facebookresearch/dinov3/blob/main/LICENSE.md) |
| | MoGe (depth) | MIT | [GitHub](https://github.com/microsoft/MoGe) |
| | BiRefNet (removes the background) | Code MIT; the author states no licence for the weights (the copy used is tagged MIT) | [GitHub](https://github.com/ZhengPeng7/BiRefNet) |
| Bones (8.7 GB) | SkinTokens | MIT (code and weights) | [GitHub](https://github.com/VAST-AI-Research/SkinTokens), [Hugging Face](https://huggingface.co/VAST-AI/SkinTokens) |
| | Qwen3 0.6B (inside SkinTokens) | Apache-2.0 | [Hugging Face](https://huggingface.co/Qwen/Qwen3-0.6B) |
| | Blender as a Python module | GPL-3.0 | [PyPI](https://pypi.org/project/bpy/) |
| Effect videos (18.1 GB) | Wan 2.2 TI2V 5B | Apache-2.0; the authors claim no rights over what you make | [GitHub](https://github.com/Wan-Video/Wan2.2), [Hugging Face](https://huggingface.co/Wan-AI/Wan2.2-TI2V-5B) |
| Pictures from words (16.1 GB) | FLUX.2 klein 4B | Apache-2.0 (the 9B model is non-commercial and is not used) | [GitHub](https://github.com/black-forest-labs/flux2), [Hugging Face](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B) |
| | Qwen3 4B (reads the words) | Apache-2.0 | [Hugging Face](https://huggingface.co/Qwen/Qwen3-4B) |
| Motions from words (20.5 GB) | NVIDIA Kimodo | Code Apache-2.0; model NVIDIA Open Model License (commercial use allowed; NVIDIA claims no ownership of what you make) | [GitHub](https://github.com/nv-tlabs/kimodo), [Hugging Face](https://huggingface.co/nvidia/Kimodo-SOMA-RP-v1.2) |
| | LLM2Vec adapters | MIT | [Hugging Face](https://huggingface.co/McGill-NLP/LLM2Vec-Meta-Llama-3-8B-Instruct-mntp) |
| | Meta Llama 3 8B Instruct | Meta Llama 3 Community License and its acceptable use policy; gated (ask for access on its page, then sign in with `hf auth login` yourself) | [Hugging Face](https://huggingface.co/meta-llama/Meta-Llama-3-8B-Instruct) |
| Runs the engines (2.1 GB) | ComfyUI | GPL-3.0 | [GitHub](https://github.com/Comfy-Org/ComfyUI) |
| 3D models on AMD cards (16.4 GB) | trellis.cpp (runs the models through Vulkan) | MIT | [GitHub](https://github.com/pwilkin/trellis.cpp) |
| | TRELLIS.2 as GGUF files, with DINOv3 and BiRefNet | The page says "see the source model": TRELLIS.2 MIT; Meta DINOv3 and BiRefNet as above | [Hugging Face](https://huggingface.co/ilintar/trellis2-gguf) |
| Pixal3D on AMD cards (11.0 GB) | Pixal3D as GGUF files, with NAF (sharpens what it reads from the picture) | MIT | [Hugging Face](https://huggingface.co/vegax87/Pixal3D), [NAF](https://github.com/valeoai/NAF) |
| Pictures from words on AMD cards (5.3 GB) | stable-diffusion.cpp (runs the model through Vulkan) | MIT | [GitHub](https://github.com/leejet/stable-diffusion.cpp) |
| | FLUX.2 klein 4B as a GGUF file (Q4_0) | Apache-2.0 | [Hugging Face](https://huggingface.co/leejet/FLUX.2-klein-4B-GGUF) |
| | Qwen3 4B as a GGUF file (Q4_K_M, reads the words) | Apache-2.0 | [Hugging Face](https://huggingface.co/unsloth/Qwen3-4B-GGUF) |
| | FLUX.2 VAE | Apache-2.0 | [Hugging Face](https://huggingface.co/Comfy-Org/Flux-2-Klein-4B) |

Motions from words are Built with Meta Llama 3.

### Tripo (optional, paid)

[Tripo](https://www.tripo3d.ai) is a cloud service with its own account and prices. The plugin can use it with an API key or through Tripo's connector: see [Tripo, two ways](#tripo-two-ways). The studio shows what a step costs, and Claude asks you before any paid step. Tripo's [terms](https://www.tripo3d.ai/terms) (last updated 13 November 2026, read 3 December 2026) say that models made on a paid plan are yours to use, sell and license, that models made on the free plan are public and you give up rights to them, and that you must not remove the labels that mark Tripo's files as AI-made.

## Cubi, the starter robot

Cubi, the robot that greets you in the studio, was made for this plugin with Tripo AI. The studio gave it fewer triangles (40,000) and smaller textures, then bones from SkinTokens and three motions (Idle, Wave, Walk) from NVIDIA Kimodo. The file (`studio/assets/cubi.glb`) is marked as AI-made.

## Third-party code

This plugin includes three.js, fflate, meshoptimizer and workflows adapted from Comfy Org's templates, all under the MIT licence. See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Licence

This plugin's own code is under the MIT licence: see [LICENSE](LICENSE). The engines it downloads, the bundled libraries and Tripo keep their own licences and terms, described above.
