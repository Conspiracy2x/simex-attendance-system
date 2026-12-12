"""Head Office browser smoke test with synthetic API responses and local Vite."""
from datetime import datetime, timedelta
import io
import json
import os
import re
from zoneinfo import ZoneInfo

from openpyxl import Workbook, load_workbook
from playwright.sync_api import expect, sync_playwright

local = os.environ.get("SIMEX_HEAD_URL", "http://localhost:8080")
api = "http://127.0.0.1:55435"
office_id = "00000000-0000-4000-8000-000000000901"
user_id = "00000000-0000-4000-8000-000000000902"
today = datetime.now(ZoneInfo("Asia/Dhaka")).date().isoformat()
past = "2025-05-06"
session = {
    "access_token": "synthetic-browser-session",
    "refresh_token": "synthetic-browser-refresh",
    "expires_at": 4102444800,
    "token_type": "bearer",
    "user": {"id": user_id, "email": "office@example.test", "aud": "authenticated"},
}
schedule = {
    "start": 540, "end": 1080, "breakMinutes": 60, "graceMinutes": 5,
    "days": [0, 1, 2, 3, 4], "overtimeAfter": 1110, "overtimeBasis": "threshold",
}
staff = [
    {"id": "00000000-0000-4000-8000-000000000910", "name": "Synthetic Office One", "code": "HQ-1", "teamId": None},
    {"id": "00000000-0000-4000-8000-000000000911", "name": "Synthetic Office Two", "code": "HQ-2", "teamId": None},
]


def setup(context, authorized):
    context.add_init_script(
        "localStorage.setItem('sb-127-auth-token', " + json.dumps(json.dumps(session)) + ");"
        "window.geoCalls=0; navigator.geolocation.getCurrentPosition=()=>window.geoCalls++;"
    )
    saved = {}
    errors = []

    def respond(route):
        request = route.request
        path = request.url.split("?")[0].replace(api, "")
        headers = {
            "access-control-allow-origin": "*",
            "access-control-allow-headers": "*",
            "access-control-allow-methods": "GET, POST, OPTIONS",
        }
        payload = request.post_data_json if request.method == "POST" else None
        if request.method == "OPTIONS":
            route.fulfill(status=204, headers=headers)
            return
        if path.endswith("/account_access"):
            data = {"status": "active", "modules": ["head_office"] if authorized else ["site_office"]}
        elif path.endswith("/user_roles"):
            data = [{"role": "manager"}]
        elif path.endswith("/profiles"):
            data = {"full_name": "Synthetic Test Manager"}
        elif path.endswith("/sites"):
            data = [{"id": office_id, "department": "head_office", "status": "active", "name": "Head Office"}] if authorized else []
        elif path.endswith("/site_policy_versions"):
            data = [{"id": "policy-1", "effective_from": "2025-01-01", "policy": {"office": schedule}, "working_days": schedule["days"]}]
        elif path.endswith("/payroll_request"):
            data = {"developer": False, "capabilities": []}
        elif path.endswith("/head_office_attendance"):
            day = payload["p_day"]
            if payload["p_action"] == "roster":
                data = [{**person, "attendance": saved.get((day, person["id"]))} for person in staff]
            else:
                for row in payload["p_rows"]:
                    entered = row["status"] == "present"
                    work = {"checkIn": row["checkIn"], "checkout": row["checkout"], "breakMinutes": 60 if entered else 0,
                            "lateMinutes": 0, "earlyMinutes": 0, "updatedAt": "2025-06-04T10:01:00Z"}
                    saved[(day,row["employeeId"])] = {
                        "office": work, "regular": 480 if entered else 0, "additional": 0, "overtime": 0,
                        "status": row["status"], "remarks": row["remarks"],
                        "source": "head_office_excel" if row.get("source") == "excel" else "head_office",
                        "updatedAt": work["updatedAt"],
                    }
                data = {"changed": len(payload["p_rows"])}
        elif path.endswith("/head_office_report"):
            data = [
                {**person, **attendance, "date": day}
                for (day, worker), attendance in saved.items()
                for person in staff if person["id"] == worker and payload["p_from"] <= day <= payload["p_to"]
            ]
        elif path.endswith("/auth/v1/user"):
            data = session["user"]
        else:
            data = []
            if not any(path.endswith("/" + name) for name in ("record_login","holidays","leave_requests")):
                errors.append(path)
        route.fulfill(status=200, headers=headers, json=data)

    context.route(api + "/**", respond)
    return errors


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.environ.get("SIMEX_PAYROLL_CHROMIUM", "/usr/bin/chromium"),
                                         args=["--no-sandbox", "--disable-dev-shm-usage"])
    for width, height in [(360,800), (768,1024), (1440,960)]:
        context = browser.new_context(viewport={"width": width, "height": height}, accept_downloads=True)
        unexpected = setup(context, True)
        page = context.new_page()
        page.goto(local + "/head-office", wait_until="domcontentloaded")
        expect(page.get_by_role("heading",name="Head Office dashboard")).to_be_visible(timeout=25000)
        expect(page.get_by_role("navigation",name="Head Office pages").get_by_text("Salary & payroll")).to_have_count(0)
        page.get_by_role("button",name="Record or correct attendance").click()
        page.get_by_role("button",name="Select visible employees").click()
        page.get_by_role("button",name="Mark absent").click()
        page.get_by_role("button",name="Confirm changes").click()
        expect(page.get_by_role("status")).to_contain_text("Saved 2 attendance entries.")
        assert page.evaluate("window.geoCalls") == 0
        page.get_by_label("Attendance date").fill(past)
        page.get_by_text("Import attendance from Excel",exact=True).click()
        workbook = Workbook()
        workbook.active.append(["Employee ID","Date","Status","Check-in","Checkout","Break (minutes)","Remarks"])
        workbook.active.append(["HQ-1",past,"present","9:00 AM","6:00 PM",60,"Reviewed paper register"])
        file = io.BytesIO()
        workbook.save(file)
        page.get_by_label("Head Office Excel workbook").set_input_files(
            {"name":"office.xlsx","mimeType":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","buffer":file.getvalue()}
        )
        expect(page.get_by_text("1 new entries ready for review.")).to_be_visible()
        page.get_by_role("button",name="Confirm Excel import").click()
        expect(page.get_by_role("status")).to_contain_text("Saved 1 attendance entry.")
        if width < 1024:
            page.get_by_role("button",name="More",exact=True).click()
        page.get_by_role("link",name="Reports",exact=True).click()
        page.get_by_label("From",exact=True).fill(past)
        page.get_by_label("To",exact=True).fill(past)
        with page.expect_download() as download:
            page.get_by_role("button",name="Download Excel").click()
        exported = list(load_workbook(io.BytesIO(download.value.path().read_bytes())).active.values)
        assert exported[3][0] == "HQ-1" and exported[3][7] == timedelta(minutes=480) and exported[3][13] == "Excel"
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
        assert not unexpected, unexpected
        context.close()
        print(f"{width}px Head Office access, GPS-free bulk absence, historical Excel import and numeric export passed.", flush=True)

    context = browser.new_context()
    setup(context, False)
    page = context.new_page()
    page.goto(local + "/head-office?view=payroll", wait_until="domcontentloaded")
    page.wait_for_url("**/access-denied")
    context.close()
    browser.close()
    print("Direct Head Office route denied for a Site Office-only manager.",flush=True)
