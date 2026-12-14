import io
import json
import os
import shutil
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import engines


class MeshyTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder)
        self.settings = str(Path(self.folder, "settings.json"))
        for mock in (patch.object(engines, "SETTINGS", self.settings),
                     patch.dict(os.environ, {"MESHY_API_KEY": "", "TRIPO_API_KEY": ""})):
            mock.start()
            self.addCleanup(mock.stop)
        self.key = "fake-meshy-unit-test"
        self.status = engines.set_key(self.key, "meshy")
        self.job = {"credits": 0}

    def image(self, name, data):
        p = Path(self.folder, name)
        p.write_bytes(data)
        return str(p)

    def response(self, result, retry="1"):
        r = io.BytesIO(json.dumps(result).encode())
        r.headers = {"Retry-After": retry}
        return r

    def check_task(self, handler, args, endpoint, output, charge, result_name):
        url = "https://assets.meshy.ai/example.glb"
        replies = [self.response({"id": "mesh-task", "status": "PENDING"}),
                   self.response({"status": "SUCCEEDED", "output": output, "consumed_credits": charge}),
                   io.BytesIO(b"glTF example")]
        with patch.object(engines.urllib.request, "urlopen", side_effect=replies) as client, \
                patch.object(engines.time, "monotonic", side_effect=range(12)):
            result = handler(self.job, args, self.folder)
        create, poll, download = [call.args[0] for call in client.call_args_list]
        self.assertEqual(create.full_url, engines.MESHY + endpoint)
        self.assertEqual(create.get_method(), "POST")
        self.assertEqual(create.get_header("Authorization"), "Bearer " + self.key)
        self.assertEqual(poll.full_url, engines.MESHY + "/tasks/mesh-task")
        self.assertEqual(poll.get_method(), "GET")
        self.assertEqual(download.full_url, url)
        self.assertIsNone(download.get_header("Authorization"))
        for req in (create, poll, download):
            self.assertEqual(req.get_header("User-agent"), "just-add-z/" + engines.VERSION)
        self.assertEqual(self.job["credits"], charge)
        self.assertEqual(Path(self.folder, result_name).read_bytes(), b"glTF example")
        return json.loads(create.data), result

    def test_key_and_balance_are_separate(self):
        self.assertTrue(self.status["meshy"]["key"])
        self.assertNotIn(self.key, json.dumps(self.status))
        self.assertFalse(self.status["tripo"]["key"])
        engines.set_key("fake-tripo-unit-test")
        with patch.object(engines.urllib.request, "urlopen", return_value=self.response({"balance": 42})) as client:
            self.assertEqual(engines.balance("meshy"), {"balance": 42, "currency": "credits"})
        self.assertEqual(client.call_args.args[0].full_url, engines.MESHY + "/balance")
        status = engines.set_key("", "meshy")
        self.assertFalse(status["meshy"]["key"])
        self.assertTrue(status["tripo"]["key"])

    def test_single_image(self):
        output = {"model_urls": {"glb": "https://assets.meshy.ai/example.glb"}}
        body, result = self.check_task(engines._meshy_generate, {"images": [self.image("front.png", b"front")]},
                                       "/image-to-3d", output, 30, "model.glb")
        self.assertEqual(body["image_url"], "data:image/png;base64,ZnJvbnQ=")
        self.assertEqual((body["ai_model"], body["texture_model"]), ("latest", "meshy-7"))
        self.assertTrue(body["should_remesh"])
        self.assertEqual(result["task_id"], "mesh-task")

    def test_multi_image_puts_the_front_first(self):
        views = {"back": self.image("back.png", b"back"), "front": self.image("front.png", b"front")}
        output = {"model_urls": {"glb": "https://assets.meshy.ai/example.glb"}}
        body, _ = self.check_task(engines._meshy_generate, {"views": views},
                                  "/multi-image-to-3d", output, 30, "model.glb")
        self.assertEqual(body["image_urls"], ["data:image/png;base64,ZnJvbnQ=", "data:image/png;base64,YmFjaw=="])

    def test_rig_from_task_and_animate(self):
        output = {"rigged_character_glb_url": "https://assets.meshy.ai/example.glb"}
        body, result = self.check_task(engines._meshy_rig, {"task_id": "image-task"}, "/rigging", output, 5, "model rigged.glb")
        self.assertEqual(body, {"input_task_id": "image-task", "animation_type": "biped"})
        self.assertEqual(result["rig_type"], "biped")
        self.job["credits"] = 0
        output = {"animation_glb_url": "https://assets.meshy.ai/example.glb"}
        body, result = self.check_task(engines._meshy_animate, {"rig_task_id": "rig-task", "animations": ["idle", "walk", "walk"]},
                                       "/animations", output, 6, "model idle walk.glb")
        self.assertEqual(body, {"rig_task_id": "rig-task", "action_ids": [0, 1]})
        self.assertEqual(result["files"][0]["names"], ["idle", "walk"])

    def test_rig_an_uploaded_glb(self):
        output = {"rigged_character_glb_url": "https://assets.meshy.ai/example.glb"}
        body, _ = self.check_task(engines._meshy_rig, {"path": self.image("imported.glb", b"glTF")},
                                  "/rigging", output, 5, "model rigged.glb")
        self.assertEqual(body, {"model_url": "data:model/gltf-binary;base64,Z2xURg==", "animation_type": "biped"})

    def test_auth_and_task_errors(self):
        err = urllib.error.HTTPError(engines.MESHY, 401, "", {}, io.BytesIO(b'{}'))
        with patch.object(engines.urllib.request, "urlopen", side_effect=err):
            with self.assertRaisesRegex(engines.EngineError, "did not accept the API key"):
                engines.balance("meshy")
        result = self.response({"id": "failed-task", "status": "FAILED", "task_error": {"message": "Picture has no subject."}})
        with patch.object(engines.urllib.request, "urlopen", return_value=result):
            with self.assertRaisesRegex(engines.EngineError, "Picture has no subject"):
                engines._meshy_task(self.job, "/image-to-3d", {}, "Making the model")


if __name__ == "__main__":
    unittest.main()
