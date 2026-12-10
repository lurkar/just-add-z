"""Small checks for the AMD (Vulkan) route: which card counts, which engines are offered, what Detail asks for.
Run from the studio folder: python -m unittest tests.test_vulkan
Nothing here starts an engine or touches the graphics card."""
import json
import os
import struct
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import local  # noqa: E402
import vulkan  # noqa: E402

# What trellis-cli prints on an RX 6600 when it is given a picture that does not exist.
TRELLIS_OUT = """[1/6] preprocess nonexist.png (BiRefNet bg removal, 1024 cascade)
ggml_vulkan: Found 1 Vulkan devices:
ggml_vulkan: 0 = AMD Radeon RX 6600 (AMD proprietary driver) | uma: 0 | fp16: 1 | bf16: 0
[trellis] using Vulkan0 (8176 MB)
birefnet_cutout: cannot load nonexist.png"""


class Card(unittest.TestCase):
    def setUp(self):
        vulkan._seen.clear()

    def tearDown(self):
        vulkan._seen.clear()

    def pc(self, nvidia=None, other=None, driver=True):
        return [mock.patch.object(local, "gpu", return_value=nvidia), mock.patch.object(local, "other_card", return_value=other),
                mock.patch.object(vulkan, "vulkan_driver", return_value=driver), mock.patch.object(vulkan, "card_mb", return_value=8176)]

    def run_with(self, patches, fn):
        for p in patches:
            p.start()
        try:
            return fn()
        finally:
            for p in patches:
                p.stop()

    def test_the_vulkan_device_is_read_from_trellis_output(self):
        self.assertEqual(vulkan.parse_devices(TRELLIS_OUT), {"name": "AMD Radeon RX 6600", "mb": 8176})
        self.assertIsNone(vulkan.parse_devices("no Vulkan here"))

    def test_an_amd_card_with_vulkan_takes_the_vulkan_route(self):
        card = self.run_with(self.pc(other={"name": "AMD Radeon RX 6600", "kind": "amd"}), vulkan.amd_card)
        self.assertEqual(card, {"name": "AMD Radeon RX 6600", "mb": 8176})

    def test_an_nvidia_card_keeps_the_comfyui_route(self):
        patches = self.pc(nvidia={"name": "NVIDIA GeForce RTX 4090", "mb": 24564})
        self.assertIsNone(self.run_with(patches, vulkan.amd_card))
        st = self.run_with(self.pc(nvidia={"name": "NVIDIA GeForce RTX 4090", "mb": 24564}), local.status)
        self.assertIs(st["parts"], local.SETUP_PARTS)
        self.assertIsNone(st["vulkan"])
        self.assertEqual(st["comfy_gb"], local.COMFY_GB)

    def test_intel_or_no_vulkan_driver_is_not_offered_the_vulkan_engines(self):
        self.assertIsNone(self.run_with(self.pc(other={"name": "Intel(R) UHD Graphics", "kind": "intel"}), vulkan.amd_card))
        vulkan._seen.clear()
        self.assertIsNone(self.run_with(self.pc(other={"name": "AMD Radeon RX 6600", "kind": "amd"}, driver=False), vulkan.amd_card))

    def test_on_amd_the_setup_offers_the_vulkan_parts_without_comfyui(self):
        patches = self.pc(other={"name": "AMD Radeon RX 6600", "kind": "amd"}) + [mock.patch.object(vulkan, "vulkan_device", return_value=None)]
        st = self.run_with(patches, local.status)
        self.assertEqual(list(st["parts"]), ["3d", "pixal3d", "pictures"])
        self.assertIsNone(st["comfy"])
        self.assertEqual(st["comfy_gb"], 0)
        self.assertIn("through Vulkan", st["gpu_note"])
        self.assertEqual(set(st["vulkan"]["unavailable"]), {"rig", "motion", "video"})


class Choice(unittest.TestCase):
    def test_detail_maps_to_resolution_and_atlas(self):
        self.assertEqual(vulkan.detail(1024), (512, None))  # draft
        self.assertEqual(vulkan.detail(2048), (1024, None))  # standard
        self.assertEqual(vulkan.detail(4096), (1024, 4096))  # high
        self.assertEqual(vulkan.detail(None), (1024, None))

    def test_pixal3d_is_not_run_at_draft_on_amd(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(vulkan, "has", return_value=True),                 mock.patch.object(vulkan, "ensure_server") as start:
            pic = os.path.join(d, "front.png")
            open(pic, "wb").close()
            with self.assertRaises(local.LocalError) as e:
                vulkan.generate({"id": "x"}, {"engine": "pixal3d", "images": [pic], "texture": 1024}, d, lambda **kw: None)
            self.assertEqual(str(e.exception), vulkan.PIXAL3D_NO_DRAFT)
            start.assert_not_called()  # refused before trellis-server starts

    def test_the_stage_is_read_from_the_server_log(self):
        self.assertEqual(vulkan._stage("[1/6] preprocess\n...\n[3/6] shape"), (3, 6))
        self.assertIsNone(vulkan._stage("starting"))

    def test_bones_motions_and_videos_say_why_on_amd(self):
        with mock.patch.object(vulkan, "active", return_value=True):
            for fn, part in ((local.rig, "rig"), (local.motion, "motion"), (local.video, "video")):
                with self.assertRaises(local.LocalError) as e:
                    fn({"id": "x"}, {}, ".", lambda **kw: None)
                self.assertEqual(str(e.exception), vulkan.UNAVAILABLE[part])


def tiny_glb(path, index_count):
    """A GLB with only the JSON a triangle count needs (no binary chunk)."""
    doc = json.dumps({"asset": {"version": "2.0"}, "accessors": [{"count": 4}, {"count": index_count}],
                      "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]}]}).encode()
    doc += b" " * (-len(doc) % 4)
    with open(path, "wb") as f:
        f.write(b"glTF" + struct.pack("<II", 2, 20 + len(doc)) + struct.pack("<II", len(doc), 0x4E4F534A) + doc)


class Robust(unittest.TestCase):
    def test_the_triangle_count_is_read_from_the_glb(self):
        with tempfile.TemporaryDirectory() as d:
            tiny_glb(os.path.join(d, "m.glb"), 3 * 1253064)
            self.assertEqual(vulkan.glb_faces(os.path.join(d, "m.glb")), 1253064)
            with open(os.path.join(d, "x.glb"), "wb") as f:
                f.write(b"not a model")
            self.assertIsNone(vulkan.glb_faces(os.path.join(d, "x.glb")))

    def test_an_engine_that_stops_gets_one_plain_line(self):
        oom = "ggml_vulkan: Device memory allocation of size 1073741824 failed.\nggml_vulkan: vk::Device::allocateMemory: ErrorOutOfDeviceMemory"
        self.assertIn("ran out of graphics memory", vulkan.why_failed("trellis.cpp", oom, 3221226505))
        self.assertIn("driver stopped responding", vulkan.why_failed("trellis.cpp", "ggml_vulkan: device lost on compute"))
        self.assertIn("no Vulkan graphics card", vulkan.why_failed("trellis.cpp", "[trellis] no usable GPU backend found and --require-gpu is set"))
        self.assertIn(".dll", vulkan.why_failed("trellis.cpp", "", -1073741515))  # 0xC0000135
        self.assertEqual(vulkan.why_failed("sd-cli", "plain log", 0xC0000005), "sd-cli stopped unexpectedly (exit code 0xc0000005).")
        for line in (vulkan.why_failed("trellis.cpp", oom), vulkan.why_failed("trellis.cpp", "", None, "HTTP 500\nTraceback ...")):
            self.assertNotIn("\n", line)

    def test_cards_under_8_gb_are_told_what_to_expect(self):
        self.assertIsNone(vulkan.card_advice(8176))
        self.assertIsNone(vulkan.card_advice(0))  # unknown
        self.assertIn("Draft only is recommended (6 GB is borderline)", vulkan.card_advice(6144))
        self.assertIn("not recommended", vulkan.card_advice(4096))

    def test_an_amd_card_without_a_vulkan_driver_says_what_to_install(self):
        vulkan._seen.clear()
        with mock.patch.object(local, "gpu", return_value=None), mock.patch.object(vulkan, "vulkan_driver", return_value=False), \
                mock.patch.object(local, "other_card", return_value={"name": "AMD Radeon RX 6600", "kind": "amd"}):
            note = local.gpu_note()
        vulkan._seen.clear()
        self.assertIn("no Vulkan driver was found", note)
        self.assertIn("Adrenalin", note)

    def test_a_chosen_trellis_folder_that_lost_files_says_which(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertIn("No trellis-server", vulkan.folder_problem(d))
            os.makedirs(os.path.join(d, "release"))
            open(os.path.join(d, "release", "trellis-server.exe" if vulkan.WIN else "trellis-server"), "w").close()
            os.makedirs(os.path.join(d, "models"))
            problem = vulkan.folder_problem(d)
            self.assertIn("is missing dinov3.gguf, birefnet.gguf, ss_dec.gguf and 7 more", problem)
            with mock.patch.object(vulkan, "_settings", return_value={"trellis_cpp_dir": d}):
                self.assertIn("incomplete", vulkan.setup_problem("trellis"))
            with self.assertRaises(ValueError):
                vulkan.set_trellis_dir(d)
        self.assertIn("not there any more", vulkan.folder_problem(os.path.join(d, "gone")))


if __name__ == "__main__":
    unittest.main()
