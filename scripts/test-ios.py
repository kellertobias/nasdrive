"""Smoke test the native client protocol on a disposable loopback-only server."""
import hashlib
import http.client
import json
import os
from pathlib import Path
import secrets
import socket
import sys
import subprocess
import tempfile
import time


def smoke(directory):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    password = secrets.token_hex(24)
    photos = directory / "Photos"
    photos.mkdir()
    bind = f"127.0.0.1:{port}"
    env = dict(PATH=os.environ["PATH"], AUTH_MODE="local", BIND_ADDR=bind,
               BASE_URL=f"http://{bind}", NASFILES_ALLOW_INSECURE_LOCAL_HTTP="1",
               SESSION_SECRET=secrets.token_hex(64), DATA_DIR=str(directory),
               SETUP_ADMIN_USER="testuser", SETUP_ADMIN_PASSWORD=password,
               COMMON_FOLDERS=json.dumps({"Photos": str(photos)}),
               DISABLE_PASSKEYS="1", SFTP_ENABLED="false", NO_SERVER_SIDE_EXECUTION="0")

    (directory/"homes").mkdir()
    env["HOME_FOLDER_ROOT"]=str(directory/"homes")
    if os.environ.get("NASDRIVE_FACE_MODELS"):
        env["NASDRIVE_FACE_MODELS"]=os.environ["NASDRIVE_FACE_MODELS"]

    def request(method, path, body=None, cookie="", expected=200, bearer=None):
        headers = {"X-NasFiles-Request": "1"}
        if bearer:
            headers["Authorization"]="Bearer "+bearer
        if cookie:
            headers["Cookie"] = cookie
        if isinstance(body, (dict, list)):
            headers["Content-Type"] = "application/json"
            body = json.dumps(body)
        client = http.client.HTTPConnection(bind, timeout=5)
        client.request(method, path, body, headers)
        res = client.getresponse()
        data = res.read()
        client.close()
        assert res.status == expected, (method, path, res.status, data[:150])
        return data, res.getheader("Set-Cookie", "").split(";")[0]

    def start():
        process = subprocess.Popen(["target/debug/nasfiles"], env=env)
        for _ in range(150):
            if process.poll() is not None:
                raise RuntimeError("Server exited")
            try:
                request("GET", "/health")
                return process
            except ConnectionRefusedError:
                time.sleep(0.1)
        process.terminate()
        raise TimeoutError()

    server = start()
    try:
        _, browser = request("POST", "/auth/local/login", {"username": "testuser", "password": password})
        proof = secrets.token_hex(32)
        challenge = hashlib.sha256(proof.encode()).hexdigest()
        if os.environ.get("DRIVE_WEB_TEST"):
            subprocess.run(["node", "scripts/test-device.cjs"], check=True, env={
                **os.environ,"DRIVE_URL":f"http://{bind}","DRIVE_COOKIE":browser,"DRIVE_CHALLENGE":challenge
            })
        grant, _ = request("POST", "/api/device/approve", {"challenge": challenge}, browser)
        request("GET", "/api/me", cookie=browser, expected=401)
        body = {"code": json.loads(grant)["code"], "verifier": proof}
        _, device = request("POST", "/auth/device/exchange", body, expected=204)
        request("POST", "/auth/device/exchange", body, expected=401)
        assert device and browser != device
        request("GET", "/api/me", cookie=device)
        data = Path("ios/App/Assets.xcassets/AppIcon.appiconset/Icon.png").read_bytes()
        path = "2024/02/29/" + hashlib.sha256(data).hexdigest() + ".png"
        file = photos / path
        file.parent.mkdir(parents=True)
        request("PUT", "/webdav/Photos/" + path, data, device, 201)
        route = "/api/photos/Photos"
        inbox = photos / "_import"
        inbox.symlink_to(directory/"homes", target_is_directory=True)
        request("PUT", "/api/photos", {"root":"Photos"}, device, 409)
        inbox.unlink()
        request("PUT", "/api/photos", {"root":"Photos"}, device, 204)
        assert inbox.is_dir() and not inbox.is_symlink()
        request("PUT", "/api/photos", {"root":"private"}, device, 403)
        request("POST", route+"/import", b"arbitrary bytes", device, 415)
        for brand in (b"heic", b"mp42"):
            truncated = bytes.fromhex("0000001066747970") + brand + bytes(4)
            request("POST", route+"/import", truncated, device, 422)
            malformed = truncated + bytes.fromhex("ffffffff6d6f6f76")
            request("POST", route+"/import", malformed, device, 422)
        request("POST", route+"Missing/import", data, device, 403)
        request("POST", route+"/import?source=../other", None, device, 404)
        request("POST", route, dict(action="album", name="../bad"), device, 400)
        request("POST", route, dict(action="album", name="Empty"), device, 204)
        request("POST", route, dict(action="album", name="Empty"), device, 409)
        request("POST", route, dict(action="add", name="Empty", path=path), device, 404)
        for action in [dict(action="register", path=path), dict(action="tags", path=path, tags="travel"),
                       dict(action="album", name="Trip"), dict(action="add", name="Trip", path=path)]:
            request("POST", route, action, device, 204)
        request("GET", "/assets/missing-build.js", cookie=device, expected=404)
        request("POST", route, dict(action="details", path=path, date="2025-02-29"), device, 400)
        request("POST", route, dict(action="details", path=path, kind="video"), device, 400)
        request("POST", route, dict(action="details", path=path, kind="generated", date="2023-04-15"), device, 204)
        edited = json.loads(request("GET",route,cookie=device)[0])["photos"][0]
        assert edited["captured"][:10]=="2023-04-15" and edited["kind"]=="generated" and edited["path"]==path
        request("POST",route,dict(action="details",path=path,kind=""),device,204)
        request("POST",route,dict(action="details",path=path,date="2024-02-29"),device,204)
        types_url = "/api/photos/settings/types"
        types = json.loads(request("GET", "/api/photos", cookie=device)[0])["imageTypes"]
        drawing = next(t for t in types if t["id"] == "drawing")
        request("POST", route, dict(action="details", paths=[path, "missing.png"], kind="drawing"), device, 404)
        assert json.loads(request("GET",route,cookie=device)[0])["photos"][0]["kind"] != "drawing"
        drawing["enabled"] = False
        request("PUT", types_url, types, device, 204)
        request("POST", route, dict(action="details", paths=[path], kind="drawing"), device, 400)
        drawing["enabled"] = True
        request("PUT", types_url, types, device, 204)
        apple = dict(action="apple_metadata",path=path,captured="2024-02-29T11:23:00",latitude=49.87,longitude=8.65,favorite=True)
        request("POST",route,dict(apple,latitude=95),device,400)
        request("POST",route,dict(apple,captured="2024-02-30T00:00:00"),device,400)
        request("POST",route,apple,device,204)
        item=json.loads(request("GET",route,cookie=device)[0])["photos"][0]
        assert item["favorite"] and item["captured"]==apple["captured"] and item["exif"]["GPSLatitude"]==49.87
        assert "_apple_location" not in item["exif"]
        filter_url = route + "/filter"
        request("PUT", filter_url, {"hiddenKinds": ["screenshot"]}, device, 204)
        server.terminate()
        server.wait()
        server = start()
        def hidden(actor):
            return json.loads(request("GET", "/api/photos", cookie=actor)[0])["hiddenKinds"]
        assert hidden(device) == ["screenshot"]
        request("PUT", filter_url, {"hiddenKinds": []}, device, 204)
        assert not hidden(device)
        library = json.loads(request("GET", route, cookie=device)[0])
        assert json.loads(request("GET", "/api/photos", cookie=device)[0])["root"] == "Photos"
        assert library["photos"][0]["tags"] == "travel"
        assert library["albums"][1]["paths"] == [path]
        assert library["albums"][1]["members"] == [file.name]
        assert library["albums"][0]["paths"] == []
        def change(action, status=204, **fields):
            request("POST", route, dict(action=action, **fields), device, status)
        def catalogue():
            return json.loads(request("GET", route, cookie=device)[0])
        reader = json.loads(request("POST", "/api/admin/users", {
            "username":"viewer","has_home":True,
            "folder_permissions":{"Photos":{"read":True,"write":False,"share":False}}
        },device)[0])
        _, reader_cookie = request("POST","/auth/local/login",{"username":"viewer","has_home":True,"password":reader["password"]})
        request("PUT", types_url, types, reader_cookie, 403)
        private=json.loads(request("GET",route,cookie=reader_cookie)[0])
        assert all(private[key]==[] for key in ["photos","albums","deleted"])
        assert json.loads(request("GET","/api/photos",cookie=reader_cookie)[0])["root"] is None
        request("POST",route,dict(action="delete_album",name="Trip"),reader_cookie,403)
        request("POST",route+"/import",data,reader_cookie,403)
        request("PUT","/api/photos",{"root":"Photos"},reader_cookie,403)
        change("rename", 409, name="Trip", new_name="Empty")
        change("cover", 409, name="Empty", path=path)
        change("cover", name="Trip", path=path)
        change("favorite", path=path, value=True)
        assert catalogue()["photos"][0]["favorite"]
        change("rename", name="Trip", new_name="Journey")
        assert catalogue()["albums"][1]["cover"] == path
        change("rename", name="Journey", new_name="Trip")
        other = path.replace("2024/02/29", "2024/03/01")
        second = photos / other
        second.parent.mkdir(parents=True)
        second.write_bytes(data)
        change("register", path=other)
        change("add", name="Trip", path=other)
        change("add", name="Trip", path=other)
        change("hidden", paths=[path,other],value=True)
        assert all(p["hidden"] for p in catalogue()["photos"])
        change("hidden", paths=[path,other],value=False)
        assert not any(p["hidden"] for p in catalogue()["photos"])
        compare = route + "/duplicates"
        review = dict(groups=[[path,other]])
        matches = json.loads(request("POST",compare,review,device)[0])["matches"]
        assert matches == [dict(keep=path,other=other,exact=True)], matches
        request("POST",compare,dict(review,clean=True),device)
        assert catalogue()["deleted"][0]["path"]==other
        assert second.read_bytes()==data
        change("restore",path=other)
        assert set(catalogue()["albums"][1]["paths"]) == {path, other}
        change("trash",path=other)
        assert catalogue()["deleted"][0]["path"]==other
        assert catalogue()["albums"][1]["paths"]==[path]
        change("restore",path=other)
        assert set(catalogue()["albums"][1]["paths"]) == {path, other}
        assert len({p["checksum"] for p in catalogue()["photos"]})==1
        change("remove", name="Trip", path=other)
        assert catalogue()["albums"][1]["paths"] == [path]
        change("forget", path=other)
        assert second.read_bytes() == data
        change("register",path=other)
        change("add",name="Empty",path=other)
        second.rename(photos/"moved.png")
        change("repair")
        assert catalogue()["albums"][0]["paths"]==[]
        assert [p["path"] for p in catalogue()["photos"]]==[path]
        assert (photos/"moved.png").read_bytes()==data
        (photos / "arrival.png").write_bytes(data)
        result = json.loads(request("POST", route+"/import?source=arrival.png&album=Empty", None, device)[0])
        assert result["path"] == path and result["duplicate"] and result["thumbnail_ready"], result
        assert (photos / "arrival.png").read_bytes() == data
        assert catalogue()["photos"][0]["tags"] == "travel"
        change("delete_album", name="Empty")
        assert file.read_bytes() == data
        parent = next((directory/"photo-albums").glob("*/*"))
        assert (parent/"Trip"/file.name).is_symlink()
        (parent/"Unsafe").symlink_to(photos, target_is_directory=True)
        change("add", 409, name="Unsafe", path=path)
        change("delete_album", 409, name="Unsafe")
        (parent/"Unsafe").unlink()
        request("POST", route, dict(action="remove", name="Trip", path=path), device, 204)
        assert file.read_bytes() == data
        assert catalogue()["albums"][0]["cover"] is None
        change("delete_album", name="Trip")
        assert catalogue()["albums"] == []
        if os.environ.get("DRIVE_MEDIA_TEST"):
            picture = directory / "test.jpg"
            heic = directory / "test.heic"
            video = directory / "test.mp4"
            subprocess.run(["magick", str(photos / "arrival.png"), "-resize", "240x240", str(picture)], check=True)
            subprocess.run(["exiftool", "-DateTimeOriginal=2020:03:21 17:20:00", "-GPSLatitude=51.2", "-GPSLatitudeRef=N", "-GPSLongitude=7.1", "-GPSLongitudeRef=E", "-Model=Test camera", str(picture)], check=True)
            if sys.platform=="darwin":
                subprocess.run(["sips", "-s","format","heic",str(picture),"--out",str(heic)],check=True)
            else:
                subprocess.run(["heif-enc","-o",str(heic),str(picture)],check=True)
            subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","color=c=green:s=160x120:d=2","-c:v","libx264","-metadata","creation_time=2020-03-21T17:20:00Z",str(video)],check=True)
            for original in (picture,heic,video):
                payload = original.read_bytes()
                imported = json.loads(request("POST", route+"/import?name="+original.name+"&date=2019-01-02&device=Test%20phone", payload, device)[0])
                key = imported["path"]
                assert imported["thumbnail_ready"], imported
                assert (photos / key).read_bytes() == payload
                if original in (picture,video):
                    assert key.startswith("2020/03/21/"), key
                    assert next(p for p in catalogue()["photos"] if p["path"] == key)["captured"] == "2020-03-21T17:20:00"
                if original == picture:
                    entry=next(p for p in catalogue()["photos"] if p["path"] == key)
                    assert entry["kind"]=="camera",entry
                    assert entry["device"]=="Test phone"
                    assert entry["exif"]["GPSLatitude"]==51.2 and entry["exif"]["Model"]=="Test camera",entry
                    assert "SourceFile" not in entry["exif"]
                thumb = request("GET", "/api/files/Photos/thumbnail?w=480&format=jpeg&path="+key, cookie=device)[0]
                assert thumb.startswith(bytes.fromhex("ffd8"))
                print("Photo import", original.name, key[:10], len(thumb), "thumbnail bytes")
                change("forget",path=key)
            for marker,kind in [("-UserComment=Screenshot","screenshot"),("-Software=Adobe Photoshop","generated")]:
                sample_file=directory/(kind+".jpg")
                subprocess.run(["exiftool","-o",str(sample_file),marker,str(picture)],check=True)
                payload=sample_file.read_bytes()
                entry_path=json.loads(request("POST",route+"/import?name=IMG_1234.JPG",payload,device)[0])["path"]
                entry=next(p for p in catalogue()["photos"] if p["path"]==entry_path)
                assert entry["kind"]==kind and "UserComment" not in entry["exif"],entry
                change("forget",path=entry_path)
            request("POST",route+"/import?name=invalid.NEF",data,device,415)
            # Exercise RAW container detection with a tiny synthetic DNG.
            raw=directory/"container.tif"
            subprocess.run(["magick","-size","12x12","xc:red",str(raw)],check=True)
            subprocess.run(["exiftool","-overwrite_original","-DNGVersion=1.4.0.0",str(raw)],check=True)
            raw_path=json.loads(request("POST",route+"/import?name=photo.DNG",raw.read_bytes(),device)[0])["path"]
            assert raw_path.endswith(".dng")
            assert next(p for p in catalogue()["photos"] if p["path"]==raw_path)["kind"]=="raw"
            change("forget",path=raw_path)
            assert len(catalogue()["photos"])==1
        if sample := os.environ.get("DRIVE_FACE_TEST"):
            composite=directory/"faces.jpg"
            subprocess.run(["magick",sample,"-crop","140x140+170+70","+repage","-duplicate","1","+append",str(composite)],check=True)
            subprocess.run(["exiftool","-Make=Test Camera","-Model=Example 42","-GPSLatitude=51.2","-GPSLatitudeRef=N","-GPSLongitude=7.1","-GPSLongitudeRef=E",str(composite)],check=True)
            result=json.loads(request("POST",route+"/import?name=faces.jpg",composite.read_bytes(),device)[0])
            def faces():
                return next(p for p in catalogue()["photos"] if p["path"]==result["path"])["faces"]
            first,second=faces()[:2]
            assert "embedding" not in first and first["id"]!=second["id"]
            change("key_face",404,person=first["id"],face=second["faceId"])
            change("key_face",person=first["id"],face=first["faceId"])
            assert any(f["key"] and f["faceId"]==first["faceId"] for f in faces())
            change("name_person",person=first["id"],name="Test person")
            change("merge_people",person=second["id"],target=first["id"])
            assert {f["name"] for f in faces()}=={"Test person"}
            change("separate_face", person=first["id"], face=first["faceId"], path=result["path"])
            corrected = {f["faceId"]:f for f in faces()}
            assert corrected[second["faceId"]]["name"]=="Test person"
            separate = corrected[first["faceId"]]
            assert separate["id"]!=first["id"] and not separate["name"] and not separate["key"]
            change("separate_face",404,person=first["id"],face=first["faceId"],path=result["path"])
            if os.environ.get("DRIVE_IDLE_TEST"):
                import sqlite3
                with sqlite3.connect(directory / "app.db") as db:
                    db.execute("DELETE FROM photo_faces WHERE path=?", (result["path"],))
                    db.execute("UPDATE photo_library SET face_scan=0,content_labels='',next_analysis=0 WHERE path=?", (result["path"],))
                deadline = time.monotonic() + 85
                while time.monotonic() < deadline:
                    with sqlite3.connect(directory / "app.db") as db:
                        ready = db.execute("SELECT COUNT(*) FROM photo_library WHERE path=? AND face_scan=1 AND content_labels<>''", (result["path"],)).fetchone()[0]
                    if ready and len(faces()) >= 2:
                        print("Idle face and content backfill passed")
                        break
                    time.sleep(2)
                else:
                    raise AssertionError("Idle analysis failed to backfill existing fixture")
            change("forget",path=result["path"])
            print("Local face detection, naming and merging passed")
        if os.environ.get("DRIVE_WEB_TEST"):
            subprocess.run(["node", "scripts/test-photos.cjs"], check=True,
                env={**os.environ,"DRIVE_URL":f"http://{bind}","DRIVE_COOKIE":device, "DRIVE_GROUP_FILE":str(composite) if sample else "",
                     "DRIVE_VIDEO_FILE":str(video) if os.environ.get("DRIVE_MEDIA_TEST") else ""})
        # Global policy gates even direct requests to a previously selected root.
        def policy(mode,root,actor=device,status=204):
            request("PUT","/api/photos",dict(mode=mode,root=root),actor,status)
        policy("shared","Photos",reader_cookie,403)
        policy("shared","Photos")
        outsider=json.loads(request("POST","/api/admin/users",{"username":"outsider","has_home":True,"folder_permissions":{}},device)[0])
        _,outside=request("POST","/auth/local/login",{"username":"outsider","password":outsider["password"]})
        assert json.loads(request("GET","/api/photos",cookie=outside)[0])["root"] is None
        request("GET",route,cookie=outside,expected=403)
        request("POST",route+"/import",data,outside,403)
        request("POST",route+"/import?source_root=unknown&source=arrival.png",None,device,403)
        request("POST",route+"/import?backup_mode=personal",data,device,409)
        assert json.loads(request("GET",route,cookie=reader_cookie)[0])["photos"]==catalogue()["photos"]
        # View preferences belong to the authenticated reader, never the shared owner.
        request("PUT", filter_url, {"hiddenKinds": ["other", "screenshot"]}, reader_cookie, 204)
        assert hidden(reader_cookie) == ["other", "screenshot"] and not hidden(device)
        for bad in [["bogus"], ["raw", "raw"], [t["id"] for t in types] + ["video"]]:
            request("PUT", filter_url, {"hiddenKinds": bad}, reader_cookie, 400)
        request("PUT", filter_url, {"hiddenKinds": []}, outside, 403)
        assert hidden(reader_cookie) == ["other", "screenshot"]
        assert json.loads(request("GET",route,cookie=reader_cookie)[0])["photos"]==catalogue()["photos"]
        request("POST",route,dict(action="album",name="Private"),reader_cookie,403)
        request("GET","/api/photos/~",cookie=device,expected=403)
        change("album",name="Live")
        change("add",name="Live",path=path)
        req=dict(root_key="Photos",path="Live",album=True,target_kind="guest",password="test-password",expires_in=3600)
        request("POST","/api/shares",req,reader_cookie,403)
        request("POST","/api/shares",dict(req,share_type="collaboration"),device,400)
        link=json.loads(request("POST","/api/shares",req,device)[0])
        public="/api/public/shares/"+link["token"]
        bearer=json.loads(request("POST",public+"/auth",{"password":"test-password"})[0])["bearer"]
        def members():
            return json.loads(request("GET",public+"/list?path=",bearer=bearer)[0])["entries"]
        assert [x["name"] for x in members()]==[file.name]
        assert request("GET",public+"/download?path="+file.name,bearer=bearer)[0]==data
        for other_name in [".cover","..%2Farrival.png",path,"arrival.png",""]:
            request("GET",public+"/download?path="+other_name,bearer=bearer,expected=404)
        change("remove",name="Live",path=path)
        assert not members()
        request("GET",public+"/download?path="+file.name,bearer=bearer,expected=404)
        change("add",name="Live",path=path)
        change("rename",name="Live",new_name="New name")
        assert len(members())==1
        change("delete_album",name="New name")
        change("album",name="New name")
        request("GET",public+"/list?path=",bearer=bearer,expected=404)
        change("delete_album",name="New name")
        (photos/"Folder").mkdir(exist_ok=True)
        request("POST",route+"/sources",dict(root="Photos",path="Folder",remove=False),device,204)
        sources=json.loads(request("GET","/api/photos",cookie=device)[0])["sources"]
        assert dict(root="Photos",path="Folder") in sources
        if os.environ.get("DRIVE_WEB_TEST"):
            assert dict(root="Photos",path="2024") in sources
        request("POST",route+"/sources",dict(root="Photos",path="Folder",remove=True),device,204)
        assert dict(root="Photos",path="Folder") not in json.loads(request("GET","/api/photos",cookie=device)[0])["sources"]
        def eventually(predicate, timeout=30):
            deadline = time.monotonic() + timeout
            while not predicate():
                if time.monotonic() >= deadline:
                    raise AssertionError("Timed out waiting for Pictures inbox")
                time.sleep(0.25)

        def scan_inbox(endpoint, changing=None):
            scan_url = endpoint + "/scan"
            def status():
                return json.loads(request("GET", scan_url, cookie=device)[0])
            started = json.loads(request("POST", scan_url, cookie=device, expected=202)[0])
            assert started["running"]
            eventually(lambda: status()["phase"] == "checking")
            displayed = json.loads(request("GET", "/api/transfer-jobs", cookie=device)[0])["picture_scan"]
            assert displayed["id"] == started["id"] and displayed["root"] == endpoint.split("/")[-1]
            assert displayed["phase"] == "checking" and 0 < displayed["check_seconds"] <= 60
            for other in (reader_cookie, outside):
                assert json.loads(request("GET", "/api/transfer-jobs", cookie=other)[0]).get("picture_scan") is None
            joined = json.loads(request("POST", scan_url, cookie=device, expected=202)[0])
            assert joined["running"] and joined["total"] == status()["total"]
            if changing:
                time.sleep(6)
                assert changing.exists()
                changing.write_bytes(changing.read_bytes() + b"finished")
            eventually(lambda: not status()["running"], timeout=110)
            finished = status()
            assert finished["phase"] == "finished" and not finished["error"], finished
            return finished

        if os.environ.get("DRIVE_INBOX_TEST"):
            # Simulate upgrading a server with an existing library but no inbox.
            server.terminate()
            server.wait()
            inbox.rmdir()
            server = start()
            eventually(inbox.is_dir)
            before_drop = {p["path"] for p in catalogue()["photos"]}
            drop = inbox / "Screenshot 2025-01-03.png"
            # PNG decoders ignore bytes following IEND. Keep distinct hashes.
            source_bytes = data + b"first drop"
            drop.write_bytes(source_bytes)
            (inbox / "alias.png").symlink_to(file)
            (inbox / "broken.jpg").write_bytes(b"not an image")
            (inbox / ".temp.png").write_bytes(data + b"hidden")
            (inbox / "nested").mkdir()
            (inbox / "nested" / "inside").mkdir()
            (inbox / "nested" / "inside" / "copy.png").write_bytes(source_bytes)
            (inbox / "nested" / "broken.jpg").write_bytes(source_bytes)
            (inbox / "nested" / "alias").symlink_to(photos / "Folder", target_is_directory=True)
            (photos / "Folder" / "not-inbox.png").write_bytes(data)
            (inbox / ".incoming").mkdir()
            (inbox / ".incoming" / "hidden.png").write_bytes(data)
            partial = inbox / "moving.png"
            partial.write_bytes(data + b"still copying")
            truncated = inbox / "truncated.png"
            truncated.write_bytes(data[:-6])
            os.utime(drop, (1735905600,1735905600))
            for method in ["GET", "POST"]:
                request(method,route+"/scan",cookie=reader_cookie,expected=403)
                request(method,route+"/scan",cookie=outside,expected=403)
            finished = scan_inbox(route, changing=partial)
            assert finished["deferred"] == 1 and finished["failed"] == 2, finished
            assert finished["imported"] == 3 and not drop.exists(), finished
            assert partial.exists() and truncated.exists()
            assert (photos / "Folder" / "not-inbox.png").is_file()
            assert (inbox / "nested" / "alias").is_symlink()
            assert (inbox / ".incoming" / "hidden.png").is_file()
            assert not (inbox / "nested" / "inside" / "copy.png").exists()
            assert not (inbox / "nested" / "broken.jpg").exists()
            partial.rename(inbox / "moving.png.part")
            result = next(p for p in catalogue()["photos"] if p["name"] == drop.name)
            assert {p["path"] for p in catalogue()["photos"]} == before_drop | {result["path"]}
            assert result["path"].startswith("2025/01/03/") and result["kind"]=="screenshot"
            assert result["device"]=="NAS · _import"
            assert (photos/result["path"]).read_bytes() == source_bytes
            assert (inbox/"broken.jpg").read_bytes()==b"not an image"
            change("trash",path=result["path"])
            # A repaired file must be imported and cleaned up after a restart.
            server.terminate()
            server.wait()
            (inbox / "broken.jpg").write_bytes(data + b"second drop")
            server = start()
            finished = scan_inbox(route)
            assert not (inbox / "broken.jpg").exists() and truncated.exists(), finished
            after = catalogue()
            assert [p["name"] for p in after["photos"] if p["path"] not in before_drop] == ["broken.jpg"]
            assert any(p["path"] == result["path"] for p in after["deleted"])
            assert not drop.exists() and (inbox/"alias.png").is_symlink()
            assert (inbox / ".temp.png").read_bytes() == data + b"hidden"
            assert (inbox / "nested" / "inside").is_dir()
            assert (photos / "arrival.png").read_bytes() == data
            if os.environ.get("DRIVE_MEDIA_TEST"):
                clip = video.read_bytes()
                assert clip[4:8] == b"ftyp"
                movies = {
                    "inbox.mp4": clip,
                    "camera.M4V": clip[:8] + b"M4V " + clip[12:],
                    "trailer.mp4": clip[:8] + b"mp4v" + clip[12:] + b"\x00\x00\x25\x00\x00\x00\x2d\x50",
                }
                for name, payload in movies.items():
                    (inbox / name).write_bytes(payload)
                finished = scan_inbox(route)
                for name, payload in movies.items():
                    assert not (inbox / name).exists(), finished
                    key = hashlib.sha256(payload).hexdigest()
                    entry = next(p for p in catalogue()["photos"] if p["checksum"] == key)
                    assert (photos / entry["path"]).read_bytes() == payload
                print("Verified MP4, M4V and video trailer cleanup passed")
            print("Shared inbox cleanup, invalid files, repairs, links and manual sources passed")
        policy("personal","~")
        personal_inbox = directory / "homes" / "testuser" / "Pictures" / "_import"
        assert personal_inbox.is_dir() and not personal_inbox.is_symlink()
        request("GET",route,cookie=device,expected=403)
        request("POST",route+"/import",data,device,403)
        home=json.loads(request("POST","/api/photos/~/import?date=2024-02-29",data,device)[0])
        assert home["path"].startswith("Pictures/2024/02/29/")
        assert len(json.loads(request("GET","/api/photos/~",cookie=device)[0])["photos"])==1
        assert json.loads(request("GET","/api/photos/~",cookie=reader_cookie)[0])["photos"]==[]
        request("POST","/api/photos/~/import?source_root=Photos&source=arrival.png",None,reader_cookie,403)
        request("POST","/api/photos/~/import?source_root=Photos&source=arrival.png",None,device)
        request("POST","/api/photos/~",dict(action="album",name="Personal"),device,204)
        request("POST","/api/photos/~",dict(action="add",name="Personal",path=home["path"]),device,204)
        personal=dict(req,root_key="~",path="Personal")
        request("POST","/api/shares",personal,reader_cookie,403)
        pl=json.loads(request("POST","/api/shares",personal,device)[0])
        public="/api/public/shares/"+pl["token"]
        bearer=json.loads(request("POST",public+"/auth",{"password":"test-password"})[0])["bearer"]
        assert len(members())==1
        assert request("GET",public+"/download?path="+members()[0]["name"],bearer=bearer)[0]==data
        if os.environ.get("DRIVE_INBOX_TEST"):
            (personal_inbox / "private.png").write_bytes(data + b"personal drop")
            def personal_photos():
                return json.loads(request("GET", "/api/photos/~", cookie=device)[0])["photos"]
            request("POST",route+"/scan",cookie=device,expected=403)
            scan_inbox("/api/photos/~")
            assert not (personal_inbox / "private.png").exists()
            assert any(p["name"] == "private.png" for p in personal_photos())
            assert len(personal_photos()) == 2
            assert json.loads(request("GET","/api/photos/~",cookie=outside)[0])["photos"]==[]
            eventually((directory / "homes" / "outsider" / "Pictures" / "_import").is_dir)
            print("Personal inbox and account isolation passed")
        policy("off","")
        request("GET",public+"/list?path=",bearer=bearer,expected=404)
        request("GET","/api/photos/~",cookie=device,expected=403)
        policy("shared","Photos")
        print("Shared and personal library, live album link isolation and policy checks passed")
        request("POST", "/auth/logout", cookie=device, expected=307)
        request("GET", "/api/me", cookie=device, expected=401)
        if simulator := os.environ.get("DRIVE_SIMULATOR"):
            subprocess.run(["xcodebuild", "-project", "ios/NASDrive.xcodeproj", "-scheme", "NASDrive",
                            "-derivedDataPath", "/tmp/NASDriveBuild", "-destination",
                            f"platform=iOS Simulator,id={simulator}", "test"], check=True,
                           env={**os.environ, "TEST_RUNNER_DRIVE_PORT": str(port),
                                "TEST_RUNNER_DRIVE_PASSWORD": password})
        print("Device handoff, restart, WebDAV, photos, albums, tags and logout passed")
    finally:
        server.terminate()
        server.wait()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp:
        smoke(Path(temp))
