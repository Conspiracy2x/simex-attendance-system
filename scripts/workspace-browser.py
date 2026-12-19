"""Responsive workspace checks using synthetic API responses."""
import csv
from datetime import datetime
from io import BytesIO, StringIO
import json
import os
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from zoneinfo import ZoneInfo

from openpyxl import Workbook, load_workbook
from playwright.sync_api import expect, sync_playwright

local = os.environ.get("SIMEX_UI_URL", "http://localhost:8080")
api = "http://127.0.0.1:55435"
prefix = "00000000-0000-4000-8000-"
site_id, office_id, user_id, team_id = [prefix + str(n).zfill(12) for n in range(810, 814)]
today = datetime.now(ZoneInfo("Asia/Dhaka")).date().isoformat()
month = today[:7] + "-01"
session = {
    "access_token": "synthetic-browser-session", "refresh_token": "synthetic-browser-refresh",
    "expires_at": 4102444800, "token_type": "bearer",
    "user": {"id": user_id, "email": "test@example.test", "aud": "authenticated"},
}
office_schedule = {"start": 540, "end": 1080, "breakMinutes": 60, "graceMinutes": 5,
                   "days": [0, 1, 2, 3, 4, 5, 6], "overtimeAfter": 1110, "overtimeBasis": "threshold"}
workers = [
    {"id": prefix + str(n).zfill(12), "employee_code": code, "full_name": name, "designation": title,
     "team_id": team_id, "status": "active", "department": "Operations", "qr_token": f"synthetic-{n}",
     "joining_date": "2023-01-01", "site_id": site_id, "employment_type": "permanent"}
    for n, code, name, title in [(820,"S-120","Synthetic Worker A","Foreman"),
        (821,"S-121","Synthetic Worker B","Machine operator"), (822,"S-122","Synthetic Worker C","Site technician")]
]
site = {"id": site_id, "name": "Riverside Project", "code": "RSP", "status": "active", "department": "site_office",
        "latitude": 23.81, "longitude": 90.41, "radius_m": 100, "max_gps_accuracy_m": 50,
        "boundary_type": "circle", "policy": {}, "working_days": [0, 1, 2, 3, 4, 5, 6]}
office = {**site, "id": office_id, "name": "Head Office", "code": "HQ", "department": "head_office", "latitude": None, "longitude": None}
structure = {"effective_from": "2025-01-01", "monthly_basic": "3000000", "hourly_rate": "15000", "daily_rate": "115385",
             "monthly_minutes": 12000, "salary_days": 26, "method": "monthly", "category": "worker", "allowances": []}
liabilities = [
    {"id": prefix + str(n).zfill(12), "status": state, "month": month, "revision": 1,
     "net": amount, "paid": "0", "calculation": {"regular": amount, "issues": [], "days": []}}
    for n, state, amount in [(850, "draft", "2450000"), (851, "historical", "2800000")]
]

def setup(context, role="developer", detailed_profile=False, scope=None):
    scope = scope if scope is not None else {}

    context.add_init_script("localStorage.setItem('sb-127-auth-token', " + json.dumps(json.dumps(session)) + ");"
        "navigator.geolocation.getCurrentPosition=(_good,bad)=>bad({code:1,message:'Location access denied'});"
        "navigator.geolocation.watchPosition=(_good,bad)=>{bad({code:1,message:'Location access denied'});return 1};")
    headers = {"access-control-allow-origin": "*", "access-control-allow-headers": "*",
               "access-control-allow-methods": "GET, POST, OPTIONS"}
    def respond(route):
        req = route.request
        path = urlparse(req.url).path.split("/")[-1]
        query = parse_qs(urlparse(req.url).query)
        payload = req.post_data_json if req.method == "POST" else None
        if req.method == "OPTIONS":
            route.fulfill(status=204, headers=headers)
            return
        if path == "account_access":
            data = {"status": "active", "modules": ["site_office","head_office"]}
            if "user_id" not in query and "modules" in scope:
                data = []
            if "modules" in scope and isinstance(data, dict):
                data.update(modules=scope["modules"], updated_at=scope.get("revision", "initial"))
        elif path == "user_roles":
            data = [{"role": role}]
        elif path == "profiles":
            data = [] if "modules" in scope and "id" not in query else {"full_name": "Synthetic Project Manager"}
        elif path == "user":
            data = session["user"]
        elif path == "sites":
            data = scope.get("sites", [site,office])
        elif path == "employees":
            data = ([{**workers[0], "staff_type": "Rigger"}, *workers[1:]]
                    if scope.get("monthly_register") else workers)
            if "import_calls" in scope:
                if req.method == "POST":
                    scope["import_calls"].append(("employees", payload))
                    data = [{"id": workers[0]["id"], "employee_code": row["employee_code"]} for row in payload]
                elif "employee_code" in query:
                    data = []
            if detailed_profile:
                selected = office if office_id in query.get("site_id", [""])[0] else site
                data = [{**workers[0], "full_name": "Synthetic Employee With a Long Full Name for Responsive Layout",
                         "site_id": selected["id"], "mobile_number": "01700000000",
                         "profile_details": {"email": "employee@example.test", "notes": "Synthetic profile data"}}]
                if req.method == "PATCH":
                    data = {"id": workers[0]["id"]}
        elif path == "payroll_review_register":
            if payload.get("p_summary"):
                data = {"gross": "12500", "deductions": "100", "net": "12400"}
            elif "combined_roster" in scope:
                offset = payload.get("p_offset", 0)
                data = {"workers": scope["combined_roster"][offset:offset + 100]}
            elif scope.get("monthly_register"):
                data = {"workers": [{**w, "status": "historical", "category": "worker", "net": "12400",
                                    "paid": None, "structure": structure,
                                    "figures": {"allowances":"100", "deductions":"100"}}
                                   for w in workers if str(payload.get("p_search","")).lower() in w["full_name"].lower()]}
            else:
                data = {"workers": [{**w,"status":liabilities[i]["status"] if i<2 else None,
                                     "category":"worker" if i<2 else None,"net":liabilities[i]["net"] if i<2 else None,
                                     "paid":"0","structure": structure if i<2 else None}
                                    for i,w in enumerate(workers)]}
        elif path == "payroll_import_reviewed_rows" and "import_calls" in scope:
            scope["import_calls"].append(("salary", {"payload": payload["p_payload"]}))
            data = [{"index": index, "status": "saved"} for index, _ in enumerate(payload["p_payload"]["rows"])]
        elif scope.get("monthly_register") and path == "payroll_monthly_register_days":
            data = [{"employeeId": worker, "staffType": "Rigger" if worker == workers[0]["id"] else None,
                     "status": "historical", "payrollHere": True, "calculation": {"dailyEarnings": ["12500", None, "0"], "dailyHours": [530/60, None, 0]}
                     if worker == workers[0]["id"] else None} for worker in payload["p_workers"]]
        elif "combined_roster" in scope and path == "monthly_salary_workbook":
            after = payload.get("p_after", "")
            data = [{"id": w["id"], "employee_id": w["id"], "status": w["status"], "net": "100",
                     "calculation": {"dailyEarnings": ["100"], "dailyHours": [1]}}
                    for w in scope["combined_roster"] if w["id"] > after][:100]
        elif scope.get("monthly_register") and path == "monthly_salary_workbook":
            data = [{**workers[0], "id": liabilities[0]["id"], "employee_id": workers[0]["id"], "staff_type": "Rigger", "status":"historical", "net":"12400","paid":None,
                     "calculation":{"dailyEarnings":["12500",None,"0"],"dailyHours":[530/60,None,0],"gross":"12500","deductions":"100"}}]
        elif scope.get("monthly_register") and path == "head_office_report":
            data = [{"id": workers[0]["id"], "code": workers[0]["employee_code"], "name": workers[0]["full_name"],
                     "date": month if payload["p_from"] <= month <= payload["p_to"] else today,
                     "staffType": "Rigger", "designation": workers[0]["designation"],
                     "status": "present", "regular": 480, "additional": 30, "overtime": 20,
                     "source": "head_office", "remarks": "", "office": {"checkIn": 540, "checkout": 1130,
                     "breakMinutes": 60, "lateMinutes": 0, "earlyMinutes": 0}}]
        elif scope.get("monthly_register") and path == "reviewed_attendance_days":
            data = [{"employeeId":workers[0]["id"],"date":day,"source":"manual","status":"present","remarks":"",
                     "regularMinutes":480,"additionalMinutes":30,"overtimeMinutes":20}
                    for day in sorted(set([month, today])) if payload["p_from"] <= day <= payload["p_to"]]
        elif path == "reviewed_attendance_days" and "import_calls" in scope:
            data = [
                {**row, "source": "excel", "attendanceEmployee": {"name": "Transferred Import Worker", "code": "OLD-EMPLOYEE"}}
                for kind, batch in scope["import_calls"] if kind == "historical"
                for row in batch["p_rows"][:1]
                if payload["p_site"] == batch["p_site"] and payload["p_from"] <= row["date"] <= payload["p_to"]
            ]
            for row in data:
                row["employeeId"] = prefix + "000000000899"
        elif path == "reviewed_attendance_days" and detailed_profile:
            is_office = payload["p_site"] == office_id
            data = [{"date": today, "employeeId": workers[0]["id"], "regularMinutes": 80,
                     "additionalMinutes": 50, "overtimeMinutes": 60, "status": "present",
                     "source": "head_office_excel" if is_office else "excel",
                     "office": {"checkIn": 540, "checkout": 1020, "lateMinutes": 0, "earlyMinutes": 0, "breakMinutes": 50} if is_office else None}]
        elif path == "employee_payment_request" and detailed_profile:
            action = payload.get("p_action")
            data = {
                "access": {"allowed": role == "developer", "administer": role == "developer", "export": role == "developer"},
                "masked": {"method": "bank", "bank_name": "Synthetic Bank With an Extremely Long Name for Testing Layout", "bank_number": "•••• 0050"},
                "reveal": {"method": "bank", "bank_name": "Synthetic Bank With an Extremely Long Name for Testing Layout", "bank_number": "0000000050"},
                "grants": [], "save": {},
            }.get(action, {})
        elif path == "teams":
            data = [{"id": team_id, "name":"Operations team", "kind":"team", "status":"active", "site_id":site_id}]
        elif path == "site_policy_versions":
            selected = query.get("site_id", [""])[0]
            data = [{"id":"office-policy","effective_from":"2025-01-01","policy":{"office":office_schedule},
                     "working_days":site["working_days"]}] if office_id in selected else []
        elif path == "manual_attendance_permission":
            data = {"allowed": role == "developer" or payload["p_site"] in scope.get("manual_locations", [])}
        elif path == "historical_attendance_request":
            action = (payload or {}).get("p_action")
            data = [{"id": w["id"],"code":w["employee_code"],"name":w["full_name"],"teamId":w["team_id"]} for w in workers] if action in ("manual_roster","roster") else []
            if action == "roster" and "selection_roster" in scope:
                data = scope["selection_roster"]
            if action in ("manual_check", "check"):
                data = [None for row in payload["p_rows"]]
            if action == "check_excel":
                data = [{"issue": None, "hours": {key: row[key] for key in
                    ("regularMinutes", "additionalMinutes", "overtimeMinutes")}} for row in payload["p_rows"]]
            if action == "manual_save":
                data = {"saved": len(payload["p_rows"])}
            if action in ("manual_check", "manual_save") and "manual_calls" in scope:
                scope["manual_calls"].append(payload)
            if action == "save" and "import_calls" in scope:
                scope["import_calls"].append(("historical", payload))
                data = {"saved": len(payload["p_rows"])}
        elif path == "head_office_attendance" and payload.get("p_action") == "save" and "import_calls" in scope:
            scope["import_calls"].append(("office", payload))
            data = {"changed": len(payload["p_rows"])}
        elif path == "head_office_attendance":
            data = [{"id": w["id"], "code": w["employee_code"], "name": w["full_name"], "attendance": None} for w in workers]
        elif path == "historical_salary_totals":
            data = {"employees":1,"net":"2800000"}
        elif path == "payroll_request":
            op = payload.get("operation")
            caps = ["view","structures","policies","reports","generate","approve","payments","import","export","adjustments","advances"] if role == "developer" else []
            if "payroll_caps" in scope:
                caps = scope["payroll_caps"]
            if op == "import" and "import_calls" in scope:
                scope["import_calls"].append(("salary", payload))
            payroll_rows = [{**w,"status":liabilities[i]["status"] if i<2 else None,"category":"worker" if i<2 else None,
                             "net":liabilities[i]["net"] if i<2 else None,"paid":"0"} for i,w in enumerate(workers)]
            picked = (payload.get("payload") or {}).get("employeeId")
            selected = next((i for i,w in enumerate(workers) if w["id"] == picked),2)
            data = {"access":{"developer":role=="developer","capabilities":caps},
                    "list":{"workers":payroll_rows},
                    "overview":{"workers":3,"drafts":1,"estimated":"2450000","payable":"0","paid":"0","outstanding":"0"},
                    "employee":{"liabilities":liabilities[selected:selected+1],"structures":[structure] if selected<2 else [],
                                "adjustments":[],"advances":[],"payments":[]}}.get(op, [])
        else:
            data = []
        route.fulfill(status=200, headers=headers, json=data)
    context.route(api + "/**", respond)

screens = {
    "attendance": ("/site-office/attendance", "Take attendance"),
    "manual": ("/site-office/attendance?manual=true", "Manual attendance"),
    "payroll": ("/site-office/salary", "Salary & Payroll"),
    "office": ("/head-office?view=attendance", "Office attendance"),
}
extra = {
    "modules": ("/modules", None), "site": ("/site-office", None), "day": ("/site-office/day", None),
    "employees": ("/site-office/employees", None), "teams": ("/site-office/teams", None),
    "leave": ("/site-office/leave", None), "reports": ("/site-office/reports", None),
    "settings": ("/site-office/settings", None), "overtime": ("/site-office/overtime", None),
    "corrections": ("/site-office/corrections", None), "sites": ("/site-office/sites", None),
    "head-dashboard": ("/head-office", None), "head-settings": ("/head-office?view=settings", None),
    "head-payroll": ("/head-office?view=payroll", None), "head-reports": ("/head-office?view=reports", None),
    "head-daily": ("/head-office?view=daily", None), "head-employees": ("/head-office?view=employees", None),
    "head-overtime": ("/head-office?view=overtime", None), "head-leave": ("/head-office?view=leave", None),
    "developer": ("/developer", None),
}
snapshot = os.environ.get("SIMEX_UI_SCREENSHOTS")
baseline = os.environ.get("SIMEX_UI_BASELINE") == "1"
visual_only = os.environ.get("SIMEX_UI_VISUAL_ONLY") == "1"
widths = [390,1440] if baseline or visual_only else [320,360,390,430,600,768,850,1024,1280,1440,1920]

def assert_fits(page, route_name, width):
    result = page.evaluate("""() => {
      const limit = document.documentElement.clientWidth;
      return { width: document.documentElement.scrollWidth,
        overflowing: [...document.querySelectorAll('main *')].filter(e => {
          const rect=e.getBoundingClientRect(); return rect.width && (rect.left < -2 || rect.right > limit + 2)
            && !e.closest('.overflow-x-auto,[data-slot=table-container]');
        }).slice(0,5).map(e=>e.outerHTML.slice(0,105)) };
    }""")
    assert result["width"] <= width + 1, (route_name,width,result)

def assert_workspace_metrics(page, route_name, width):
    metrics = page.evaluate("""() => {
      const px = (element, property) => parseFloat(getComputedStyle(element)[property]);
      const main = document.querySelector('#main-content');
      const heading = document.querySelector('.page-heading');
      const nav = [...document.querySelectorAll('.workspace-layout nav[aria-label]')]
        .find(element => element.getClientRects().length > 0);
      const item = nav.querySelector('a');
      const context = document.querySelector('.workspace-context');
      const register = document.querySelector('.attendance-register');
      const header = register?.querySelector('.register-header > :first-child');
      const row = register?.querySelector('.register-row:not(.register-header) > :first-child');
      const firstControl = main.querySelector('input');
      return {
        font: px(heading.querySelector('p'), 'fontSize'),
        heading: px(heading.querySelector('h1'), 'fontSize'),
        navigation: px(item, 'fontSize'), navHeight: item.getBoundingClientRect().height,
        gutter: px(main, 'paddingLeft'),
        sectionGap: heading.getBoundingClientRect().top - context.getBoundingClientRect().bottom,
        registerAlignment: header?.getClientRects().length && row
          ? Math.abs(header.getBoundingClientRect().left - row.getBoundingClientRect().left) : 0,
        controlFont: firstControl ? px(firstControl, 'fontSize') : null,
      };
    }""")
    assert metrics["font"] >= 15 and metrics["heading"] >= 28, (route_name, width, metrics)
    assert metrics["navigation"] >= 13 and metrics["navHeight"] >= 44, (route_name, width, metrics)
    assert metrics["gutter"] >= 16 and metrics["sectionGap"] >= 20, (route_name, width, metrics)
    assert metrics["registerAlignment"] <= 1, (route_name, width, metrics)
    if route_name in ("office", "manual", "payroll"):
        assert metrics["controlFont"] >= 16, (route_name, width, metrics)


def check_employee_profiles(browser):
    from datetime import timedelta
    from io import BytesIO
    import re
    from openpyxl import load_workbook

    def assert_dialog_fits(dialog, width):
        assert dialog.evaluate("""element => {
            const rect = element.getBoundingClientRect();
            return rect.left >= 0 && rect.right <= window.innerWidth + 1 &&
                element.scrollWidth <= element.clientWidth + 1 &&
                [...element.querySelectorAll('[role=tab]')].every(tab => tab.offsetHeight >= 44);
        }"""), width

    for width in (360, 390, 768, 1024, 1440, 1920):
        role = "manager" if width == 390 else "developer"
        context = browser.new_context(viewport={"width": width, "height": 900}, accept_downloads=True)
        setup(context, role, detailed_profile=True)
        page = context.new_page()
        for department, path in (("Site Office", "/site-office/employees"), ("Head Office", "/head-office?view=employees")):
            print(f"Checking {department} profile at {width}px", flush=True)
            page.goto(local + path, wait_until="domcontentloaded")
            page.get_by_role("button", name=re.compile("^Synthetic Employee With a Long Full Name")).click(timeout=20000)
            dialog = page.get_by_role("dialog")
            expect(dialog.get_by_role("tab", name="Info")).to_have_attribute("aria-selected", "true")
            expect(dialog.get_by_role("tab")).to_have_count(3 if role == "developer" else 2)
            expect(dialog.get_by_text("employee@example.test", exact=True)).to_be_visible()
            if role == "developer":
                expect(dialog.get_by_text("•••• 0050", exact=True)).to_be_visible()
                expect(dialog.get_by_text("0000000050", exact=True)).to_have_count(0)
                dialog.get_by_role("button", name="Reveal payment details").click()
                expect(dialog.get_by_text("0000000050", exact=True)).to_be_visible()
                dialog.get_by_role("button", name="Hide details").click()
                expect(dialog.get_by_text("0000000050", exact=True)).to_have_count(0)
            else:
                expect(dialog.get_by_text("Payment details require separate access.")).to_be_visible()
                expect(dialog.get_by_role("button", name="Reveal payment details")).to_have_count(0)
            assert_dialog_fits(dialog, width)
            dialog.get_by_role("tab", name="Attendance").click()
            expect(dialog.get_by_role("heading", name="Daily attendance history")).to_be_visible()
            expect(dialog.get_by_text("1 hour 20 minutes", exact=True).first).to_be_visible()
            expect(dialog.get_by_text("50 minutes", exact=True).first).to_be_visible()
            expect(dialog.get_by_text("Not recorded", exact=True).filter(visible=True).first).to_be_visible()
            assert_dialog_fits(dialog, width)
            if width in (360, 1440):
                with page.expect_download() as download:
                    dialog.get_by_role("button", name="Download attendance report").click()
                sheet = load_workbook(BytesIO(download.value.path().read_bytes())).active
                assert sheet["A1"].font.bold and sheet["A3"].font.bold
                assert sheet["A3"].fill.fgColor.rgb.endswith("FFFFFF") and sheet["A3"].border.bottom.style == "thin"
                assert sheet.freeze_panes == "A4" and sheet.print_title_rows == "$3:$3", (sheet.freeze_panes, sheet.print_title_rows)
                worked_row = next(row for row in range(4, sheet.max_row) if sheet.cell(row, 2).value == "Present")
                assert sheet.cell(worked_row, 6).data_type == "d" and sheet.cell(worked_row, 6).value == timedelta(minutes=80), sheet.cell(worked_row, 6).value
                assert sheet.cell(worked_row, 7).value == timedelta(minutes=50)
                assert sheet.cell(sheet.max_row, 6).font.bold
            if snapshot and width in (360,1440):
                dialog.screenshot(path=Path(snapshot) / f"{department.replace(' ', '-')}-attendance-{width}.png")
            if role == "developer":
                dialog.get_by_role("tab", name="Salary").click()
                expect(dialog.get_by_role("heading", name="Current salary structure")).to_be_visible()
            dialog.get_by_role("tab", name="Info").click()
            dialog.get_by_role("button", name="Edit employee").click()
            expect(dialog.get_by_label("Email")).to_have_value("employee@example.test")
            assert dialog.evaluate("element => element.scrollWidth <= element.clientWidth + 1")
            page.keyboard.press("Escape")
        print(f"{width}px employee profile, attendance, payment permissions and form checks passed in both offices", flush=True)
        context.close()


def check_permission_routes(browser):
    import re

    headquarters = {"modules":["head_office"],"sites":[office]}
    for role, width in (("developer", 390), ("admin", 1280), ("manager", 390)):
        scope = {**headquarters} if role != "manager" else {"modules":["site_office","head_office"],"sites":[site,office]}
        context = browser.new_context(viewport={"width":width,"height":900})
        setup(context, role, detailed_profile=True, scope=scope)
        page = context.new_page()
        page.goto(local + "/site-office/sites", wait_until="domcontentloaded")
        if role == "developer":
            expect(page.get_by_role("button", name="Create first site")).to_be_visible(timeout=20000)
            scope["sites"] = [site,office]
            page.reload(wait_until="domcontentloaded")
            expect(page.get_by_text("Riverside Project", exact=True).last).to_be_visible(timeout=20000)
        elif role == "admin":
            page.wait_for_url("**/access-denied",timeout=20000)
        else:
            expect(page.get_by_text("Riverside Project", exact=True).last).to_be_visible(timeout=20000)
            expect(page.get_by_role("button", name="Create first site")).to_have_count(0)
            page.goto(local+"/site-office/salary",wait_until="domcontentloaded")
            expect(page.get_by_text("Payroll access is required",exact=False)).to_be_visible(timeout=20000)
            scope.update(modules=["head_office"],sites=[office],revision="changed")
            page.evaluate("window.dispatchEvent(new Event('focus'))")
            page.wait_for_url("**/access-denied",timeout=20000)

        page.goto(local+"/head-office?view=employees",wait_until="domcontentloaded")
        page.get_by_role("button",name=re.compile("^Synthetic Employee With a Long Full Name")).click(timeout=20000)
        dialog=page.get_by_role("dialog")
        if role=="developer":
            expect(dialog.get_by_role("tab",name="Salary")).to_be_visible()
            expect(dialog.get_by_role("button",name="Reveal payment details")).to_be_visible()
            expect(page.get_by_role("link",name="Manage payroll and payment access")).to_have_count(0)
            page.keyboard.press("Escape")
            link=page.get_by_role("link",name="Manage payroll and payment access")
            expect(link).to_be_visible()
            link.click()
            expect(page.get_by_role("tab",name="Accounts")).to_have_attribute("aria-selected","true")
            page.goto(local+"/site-office/employees",wait_until="domcontentloaded")
            page.get_by_role("button",name=re.compile("^Synthetic Employee With a Long Full Name")).click(timeout=20000)
            expect(dialog.get_by_role("button",name="Reveal payment details")).to_be_visible()
        else:
            expect(dialog.get_by_role("tab",name="Salary")).to_have_count(0)
            expect(dialog.get_by_text("Payment details require separate access.")).to_be_visible()
            page.goto(local+"/developer?view=accounts",wait_until="domcontentloaded")
            page.wait_for_url("**/access-denied",timeout=20000)
        print(f"{role}: direct routes, account controls and financial access render as expected",flush=True)
        context.close()

def check_import_screens(browser):
    from datetime import timedelta
    from io import BytesIO
    from openpyxl import Workbook, load_workbook

    def workbook(rows):
        book = Workbook()
        for row in rows:
            book.active.append(row)
        data = BytesIO()
        book.save(data)
        return data.getvalue()

    yesterday = (datetime.fromisoformat(today) - timedelta(days=1)).date().isoformat()
    earlier = (datetime.fromisoformat(today) - timedelta(days=2)).date().isoformat()
    if earlier[:7] != today[:7]:
        earlier = yesterday
    history_header = ["Employee ID", "Date", "Regular Hours", "Additional Hours", "Overtime Hours", "Attendance Status", "Remarks", "Shift Type"]
    history_data = [
        ["S-120", yesterday, 8, 0, 1, "present", "Synthetic register", "Day Shift"],
        ["S-121", earlier, 7, 1, 0, "present", "Synthetic register", "Day Shift"],
        ["S-122", today, 8, 0, 0, "present", "Today is not eligible", "Day Shift"],
        ["NO-MATCH", yesterday, 8, 0, 0, "present", "Correct this ID", "Day Shift"],
    ]
    directory = Path(os.environ["SIMEX_UI_SCREENSHOTS"])
    directory.mkdir(parents=True, exist_ok=True)

    for width in (360, 390, 768, 1024, 1440, 1920):
        calls = []
        context = browser.new_context(viewport={"width": width, "height": 900}, accept_downloads=True)
        setup(context, scope={"import_calls": calls})
        page = context.new_page()
        test_actions = width == 390
        screenshot = width in (360, 1440)

        def get_upload(name):
            return page.locator(f'input[type=file][aria-label="{name}"]')

        def choose(name, content, filename="synthetic-workbook.xlsx", media="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"):
            upload = get_upload(name)
            expect(upload).to_be_hidden()
            upload.set_input_files({"name": filename, "mimeType": media, "buffer": content})

        def capture(name, anchor=None):
            assert_fits(page, name, width)
            if anchor is not None:
                anchor.scroll_into_view_if_needed()
                assert anchor.evaluate("element => element.getBoundingClientRect().right <= window.innerWidth + 1")
            if screenshot:
                page.screenshot(path=directory/f"{name}-{width}.png", animations="disabled")

        page.goto(local + "/site-office/salary?history=true", wait_until="domcontentloaded")
        browse = page.get_by_role("button", name="Browse files")
        expect(browse).to_be_enabled(timeout=20000)
        expect(page.get_by_label("Month and year")).to_have_value(today[:7])
        if test_actions:
            with page.expect_download() as event:
                page.get_by_role("button", name="Download Historical attendance template").click()
            assert load_workbook(BytesIO(event.value.path().read_bytes())).active["A1"].value == "Employee ID"
            choose("Historical attendance workbook", b"unsupported", "record.txt", "text/plain")
            expect(page.get_by_text("Choose a supported file", exact=False)).to_be_visible()
            choose("Historical attendance workbook", b"not an Excel archive")
            expect(page.get_by_text("Could not prepare this file.")).to_be_visible()
            page.get_by_role("button", name="Remove file").click()
            expect(browse).to_be_enabled()
            with page.expect_file_chooser() as chooser:
                browse.press("Space")
            chooser.value.set_files({"name": "attendance.xlsx", "mimeType": "application/octet-stream",
                                     "buffer": workbook([history_header, *history_data])})
        else:
            choose("Historical attendance workbook", workbook([history_header, *history_data]), "December attendance with a particularly long filename for review.xlsx")
        review = page.get_by_role("button", name="Prepare attendance preview")
        expect(review).to_be_visible()
        capture("site-attendance-upload", page.get_by_role("region", name="Historical attendance workbook"))
        review.click()
        expect(page.get_by_text("Import only completed dates before today in Bangladesh.").last).to_be_visible()
        capture("site-attendance-review", page.get_by_role("heading", name="Review attendance"))
        if test_actions:
            row = page.locator("li").filter(has_text="NO-MATCH")
            row.get_by_role("button", name="Edit row").click()
            page.get_by_label("Employee ID", exact=True).last.fill("S-122")
            page.get_by_role("button", name="Save row edits").click()
            page.get_by_role("checkbox", name="Skip invalid, duplicate and unmatched rows").check()
            page.get_by_role("button", name="Check selected rows").click()
            page.get_by_role("checkbox", name="I reviewed the historical hours and employee matches").check()
            page.get_by_role("button", name="Import 3 attendance records").click()
            expect(page.get_by_role("heading", name="Import results")).to_be_visible()
            history = [payload for kind, payload in calls if kind == "historical"]
            assert len(history) == 1 and len(history[0]["p_rows"]) == 3
            assert {row["date"] for row in history[0]["p_rows"]} == {yesterday, earlier}
            assert history[0]["p_overtime_reviewed"] is False
            page.goto(local + f"/site-office/day?date={yesterday}&status=present", wait_until="domcontentloaded")
            page.get_by_role("button", name="Transferred Import Worker, open the full day").click(timeout=10000)
            expect(page.get_by_role("dialog").get_by_text("Historical Excel import")).to_be_visible()
            expect(page.get_by_role("dialog").get_by_text("No live GPS or photos", exact=False)).to_be_visible()
            page.keyboard.press("Escape")
            page.goto(local + "/site-office/overtime", wait_until="domcontentloaded")
            expect(page.get_by_text("Transferred Import Worker", exact=False)).to_be_visible(timeout=10000)

        page.goto(local + "/site-office/employees", wait_until="domcontentloaded")
        page.get_by_role("button", name="Import Excel", exact=True).click(timeout=20000)
        dialog = page.get_by_role("dialog")
        expect(dialog.get_by_role("button", name="Browse files")).to_be_enabled()
        employee_file = b"Employee ID,Name,Employment Type\nNEW-100,New Worker,permanent\n,Missing ID,not a real type"
        choose("Employee spreadsheet", employee_file, "employee-import.csv", "text/csv")
        expect(dialog.get_by_text("New Worker", exact=True)).to_be_visible()
        capture("employee-import", dialog)
        if test_actions:
            dialog.get_by_role("button", name="Deselect all records").click()
            dialog.get_by_role("button", name="Select valid rows only").click()
            expect(dialog.get_by_text("2 total · 1 selected · 1 valid selected · 1 excluded")).to_be_visible()
            dialog.get_by_role("button", name="Confirm import (1)").click()
            expect(dialog.get_by_text("1 employees added.", exact=False)).to_be_visible()
            assert len([call for call in calls if call[0] == "employees"]) == 1
        page.keyboard.press("Escape")

        page.goto(local + "/head-office?view=attendance", wait_until="domcontentloaded")
        page.get_by_role("button", name="Import Excel", exact=True).click(timeout=20000)
        head_header = ["Employee ID","Date","Status","Check-in","Checkout","Break (minutes)","Remarks"]
        head_rows = [head_header, ["S-120", today, "absent", "", "", "", "Synthetic entry"],
                     ["BAD-CODE", today, "absent", "", "", "", "Synthetic entry"]]
        choose("Head Office Excel workbook", workbook(head_rows), "office-attendance.xlsx")
        expect(page.get_by_text("Synthetic Worker A", exact=True).last).to_be_visible()
        expect(page.get_by_text("Enter the ID of an employee assigned to Head Office on this date.")).to_be_visible()
        capture("head-attendance-review", page.get_by_role("heading", name="Review attendance"))
        if test_actions:
            page.get_by_role("button", name="Deselect all records").click()
            page.get_by_role("searchbox", name="Search employees").fill("Synthetic Worker A")
            page.get_by_role("button", name="Select all matching rows", exact=True).click()
            expect(page.get_by_text("2 total · 1 selected · 1 valid selected · 1 excluded")).to_be_visible()
            page.get_by_role("button", name="Confirm import (1)").click()
            expect(page.get_by_text("Imported", exact=True)).to_be_visible()
            assert len([call for call in calls if call[0] == "office"]) == 1

        for department, endpoint in (("site", "/site-office/salary"), ("head", "/head-office?view=payroll")):
            page.goto(local + endpoint, wait_until="domcontentloaded")
            employee_tab = page.get_by_role("button", name="Employee Salaries", exact=True)
            employee_tab.click(timeout=25000)
            expect(employee_tab).to_have_attribute("aria-current", "page", timeout=15000)
            import_button = page.get_by_role("button", name="Excel import", exact=True)
            expect(import_button).to_be_visible(timeout=15000)
            import_button.click()
            page.get_by_text("Import Excel workbook", exact=True).click()
            expect(page.get_by_role("button", name="Browse files")).to_be_enabled()
            if test_actions and department == "site":
                with page.expect_download() as event:
                    page.get_by_role("button", name="Download Salary structure template").click()
                assert load_workbook(BytesIO(event.value.path().read_bytes())).active["A1"].value == "Employee ID"
            capture(f"{department}-salary-structures", page.get_by_role("region", name="Salary Excel workbook"))
            if test_actions and department == "site":
                page.get_by_label("Effective date for blank rows", exact=False).fill("2026-01-01")
                headers = ["Employee ID", "Name", "Category", "Method", "Custom basis", "Monthly Basic", "Monthly Hours",
                           "Monthly Salary Days", "Daily Hours", "Hourly Rate", "Daily Rate", "Overtime Rate",
                           "Food Allowance", "Mobile Allowance", "Other Allowance", "Effective Date"]
                choose("Salary Excel workbook", workbook([headers, ["S-120", "Synthetic Worker A", "worker", "monthly", None, 15000, 208, 26, 8]]), "salary-structures.xlsx")
                expect(page.get_by_text("Structure row 2", exact=False).first).to_be_visible()
                page.get_by_role("button", name="Deselect all records").click()
                page.get_by_role("button", name="Select valid rows only").click()
                expect(page.get_by_text("1 total · 1 selected · 1 valid selected · 0 excluded")).to_be_visible()
                page.get_by_role("checkbox", name="I reviewed employee matches", exact=False).check()
                page.get_by_role("button", name="Confirm import (1)").click()
                expect(page.get_by_text("Imported 1 salary records", exact=False)).to_be_visible()
                payload = [payload for kind,payload in calls if kind == "salary"][0]["payload"]
                assert payload["mode"] == "structures" and payload["rows"][0]["effectiveFrom"] == "2026-01-01"
            page.get_by_label("Import type").select_option("historical")
            expect(page.get_by_label("Historical month")).to_be_visible()
            capture(f"{department}-salary-history", page.get_by_role("region", name="Salary Excel workbook"))
            if test_actions and department == "head":
                last = (datetime.fromisoformat(month) - timedelta(days=1)).date().isoformat()[:7]
                page.get_by_label("Historical month").fill(last)
                headers = ["Employee ID", "Name", "Designation", "Total Hours", "Basic Earnings", "Food Allowance",
                           "Mobile Allowance", "Other Allowance", "Advance Deduction", "Other Deductions", "Gross", "Net Payable"]
                choose("Salary Excel workbook", workbook([headers, ["S-120", "Synthetic Worker A", "Foreman", 160, 15000, 0, 0, 0, 0, 0, 15000, 15000]]), "salary-history.xlsx")
                expect(page.get_by_text("Salary History row 2", exact=False).first).to_be_visible()
                page.get_by_role("checkbox", name="I reviewed employee matches", exact=False).check()
                page.get_by_role("button", name="Confirm import (1)").click()
                expect(page.get_by_text("Imported 1 salary records", exact=False)).to_be_visible()
                payroll_calls = [payload["payload"] for kind,payload in calls if kind == "salary"]
                assert len(payroll_calls) == 2 and payroll_calls[1]["mode"] == "historical"
                assert payroll_calls[1]["month"] == last + "-01"
        context.close()
        print(f"{width}px checked: Site Office attendance, employee import, Head Office attendance and both salary views", flush=True)



def check_manual_permissions(browser):
    cases = [("developer", [], True, 390), ("admin", [site_id, office_id], True, 768),
             ("manager", [site_id, office_id], True, 1440), ("manager", [], False, 390)]
    for role, locations, allowed, width in cases:
        context = browser.new_context(viewport={"width": width, "height": 940})
        scope = {"manual_locations": locations, "manual_calls": [], "import_calls": []}
        setup(context, role=role, scope=scope)
        context.add_init_script("""
            window.simexGeoReads = 0;
            for (const method of ['getCurrentPosition','watchPosition']) {
              Object.defineProperty(navigator.geolocation, method, {
                value: (_ok, reject) => { window.simexGeoReads++; reject?.({code:1,message:'Permission denied'}); return 1; }
              });
            }
        """)
        page = context.new_page()
        page.goto(local + "/site-office/attendance?manual=true", wait_until="domcontentloaded")
        expect(page.get_by_role("heading", name="Manual attendance", exact=True)).to_be_visible(timeout=25000)
        if allowed:
            for is_today in (True, False):
                if is_today:
                    page.get_by_role("button", name="Today", exact=True).click()
                else:
                    page.get_by_role("button", name="Previous day", exact=True).click()
                page.get_by_role("button", name="Select this page").click()
                details = page.locator("details").filter(has_text="Shared hours and remarks").first
                if details.locator("summary").is_visible() and details.get_attribute("open") is None:
                    details.locator("summary").click()
                details.get_by_label("Attendance type").select_option("leave" if is_today else "absent")
                details.get_by_label("Reason for the entry").fill("Reviewed attendance register")
                page.get_by_role("button", name="Review entries").click()
                page.get_by_role("button", name="Save manual attendance").click()
                expect(page.get_by_text("Saved 3 manual attendance entries.")).to_be_visible()
            assert len(scope["manual_calls"]) == 4
            for request in scope["manual_calls"]:
                assert all("location" not in row for row in request["p_rows"])
        else:
            expect(page.get_by_text("You need Manual Attendance permission", exact=False)).to_be_visible()
            expect(page.get_by_role("button", name="Review entries")).to_have_count(0)
            assert not scope["manual_calls"]
        assert page.evaluate("window.simexGeoReads") == 0
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        page.goto(local + "/head-office?view=attendance", wait_until="domcontentloaded")
        expect(page.get_by_role("heading", name="Office attendance")).to_be_visible(timeout=25000)
        if allowed:
            for is_today in (True, False):
                if not is_today:
                    page.get_by_role("button", name="Previous date").click()
                page.get_by_role("button", name="Select this page").click()
                page.get_by_role("button", name="Mark absent").click()
                if not is_today:
                    page.get_by_role("textbox", name="Bulk entry remarks").fill("Reviewed office history")
                page.get_by_role("button", name="Review bulk changes").click()
                page.get_by_role("button", name="Review entries").click()
                page.get_by_role("button", name="Save attendance", exact=True).click()
                expect(page.get_by_text("Saved 3 attendance entries.")).to_be_visible()
            assert len([call for call in scope["import_calls"] if call[0] == "office"]) == 2
        else:
            expect(page.get_by_text("You need Manual Attendance permission", exact=False)).to_be_visible()
            expect(page.get_by_role("button", name="Select this page")).to_have_count(0)
        assert page.evaluate("window.simexGeoReads") == 0
        page.goto(local + "/site-office/attendance", wait_until="domcontentloaded")
        expect(page.get_by_text("Attendance blocked", exact=True)).to_be_visible()
        page.get_by_role("button", name="QR scan", exact=True).click()
        expect(page.get_by_role("button", name="Location must be verified first")).to_be_disabled()
        print(f"{role} at {width}px: manual {'allowed' if allowed else 'denied'} in both departments and live QR blocked.", flush=True)
        context.close()


def check_monthly_register(browser):
    output = Path(os.environ["SIMEX_UI_SCREENSHOTS"])
    output.mkdir(parents=True, exist_ok=True)
    for width, department, url, report in [
        (1440, "site", "/site-office/salary", "/site-office/reports"),
        (390, "head", "/head-office?view=payroll", "/head-office?view=daily"),
    ]:
        context = browser.new_context(viewport={"width": width, "height": 940}, accept_downloads=True)
        setup(context, scope={"monthly_register": True})
        page = context.new_page()
        page.goto(local + url, wait_until="domcontentloaded", timeout=90000)
        page.get_by_role("button", name="Monthly Salary", exact=True).click(timeout=30000)
        expect(page.get_by_role("button", name="Combined", exact=True)).to_be_visible(timeout=25000)
        for view in ["Attendance", "Salary", "Combined"]:
            page.get_by_role("button", name=view, exact=True).click()
            mobile = width < 500
            table = page.get_by_role("region", name=f"{view} monthly register")
            row = (page.locator("section").filter(has=page.get_by_role("button", name="Synthetic Worker A",exact=True)).filter(has=page.get_by_role("button",name="Daily breakdown")).last if mobile
                   else table.get_by_role("row").filter(has_text="Synthetic Worker A"))
            expect(row.get_by_text("Rigger", exact=False).first).to_be_visible()
            expect(row.get_by_text("Foreman", exact=False).first).to_be_visible()
            if mobile:
                row.get_by_role("button", name="Daily breakdown").click()
            if view == "Attendance":
                expect(row.get_by_text("Present", exact=False).first).to_be_visible()
            if view != "Salary":
                expect(row.get_by_text("8 hours 50 minutes", exact=False).first).to_be_visible()
            if view != "Attendance":
                expect(row.get_by_text("BDT 125.00", exact=False).first).to_be_visible()
                expect(row.get_by_text("BDT 0.00", exact=True).first).to_be_visible()
            if view == "Combined":
                (row.locator("li button").first if mobile else row.get_by_role("button", name="details").first).click()
                dialog = page.get_by_role("dialog")
                expect(dialog.get_by_text("Saved daily earnings")).to_be_visible()
                page.screenshot(path=output / f"{department}-daily-details.png")
                page.keyboard.press("Escape")
            if mobile:
                row.scroll_into_view_if_needed()
                row.get_by_role("button", name="Daily breakdown").click()
            else:
                table.scroll_into_view_if_needed()
                assert table.evaluate("el => el.scrollWidth > el.clientWidth")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
            page.screenshot(path=output / f"{department}-{view.lower()}.png")
        for kind in ["Attendance", "Salary"]:
            with page.expect_download() as download:
                page.get_by_role("button", name=f"Download {kind} Excel", exact=True).click()
            workbook_path = output.parent / f"SIMEX_{department}_{kind}_sample.xlsx"
            download.value.save_as(workbook_path)
            file = load_workbook(workbook_path)
            assert file.sheetnames == [f"Monthly {kind}"]
            sheet = file.active
            rows = list(sheet.values)
            heading = rows[2]
            assert heading.index("Current Staff Type") == len(heading) - 1
            date = heading.index(month)
            assert rows[3][date] is not None and rows[3][date + 1] is None
            assert sheet["A3"].font.bold and sheet["A3"].border.bottom.style == "thin"
            assert sheet["A4"].border.bottom.style == "thin"
            assert sheet["A4"].fill.fgColor.rgb.endswith("FFFFFF")
            assert sheet.freeze_panes == "D4"
            if kind == "Salary":
                assert rows[3][date:date + 3] == (125, None, 0)
                assert rows[-1][heading.index("Net payable (BDT)")] == 124
            else:
                assert sheet.cell(4, date + 1).number_format.startswith("[h]")
                assert rows[3][date].total_seconds() == 530 * 60
        with page.expect_download() as download:
            page.get_by_role("button", name="Download Combined Excel", exact=True).click()
        combined = load_workbook(BytesIO(Path(download.value.path()).read_bytes()))
        assert combined.sheetnames == ["Combined Attendance & Salary"]
        sheet = combined.active
        assert sheet.freeze_panes == "D5" and sheet.print_title_rows == "$3:$4"
        assert sheet.page_setup.orientation == "landscape"
        assert str(sheet.merged_cells).find("I3:J3") >= 0 and sheet["I3"].value == month
        assert sheet["I4"].font.bold and sheet["J5"].border.bottom.style == "thin"
        assert sheet["J5"].number_format.startswith('"BDT "')
        assert sheet["I5"].value.total_seconds() == 530 * 60 and sheet["J5"].value == 125
        assert sheet["K5"].value is None and sheet["L5"].value is None
        assert sheet["M5"].value.total_seconds() == 0 and sheet["N5"].value == 0
        assert sheet["A9"].value is None and sheet["A8"].value == "Monthly grand total"
        headings = [cell.value for cell in sheet[4]]
        assert sheet.cell(8, headings.index("Net Payable (BDT)") + 1).value == 124
        page.goto(local + report, wait_until="domcontentloaded", timeout=90000)
        staff = (page.get_by_role("cell", name="Rigger", exact=True) if department=="site"
                 else page.get_by_text("Staff Type: Rigger", exact=True))
        expect(staff.first).to_be_visible(timeout=25000)
        staff.first.scroll_into_view_if_needed()
        page.screenshot(path=output / f"{department}-attendance-report.png")
        with page.expect_download() as download:
            page.get_by_role("button", name="CSV", exact=False).first.click()
        csv_rows = list(csv.reader(StringIO(Path(download.value.path()).read_text(encoding="utf-8-sig"))))
        assert csv_rows[0].index("Designation") == csv_rows[0].index("Staff Type") + 1
        assert csv_rows[1][csv_rows[0].index("Staff Type")] == "Rigger"
        with page.expect_download() as download:
            page.get_by_role("button", name="Download Excel" if department=="head" else "Excel", exact=True).first.click()
        ws = load_workbook(BytesIO(Path(download.value.path()).read_bytes())).active
        grid = list(ws.values)
        header = next(row for row in grid if "Staff Type" in row)
        assert header.index("Designation") == header.index("Staff Type") + 1
        page.emulate_media(media="print")
        expect(page.get_by_role("columnheader", name="Staff Type")).to_be_visible()
        expect(page.get_by_role("columnheader", name="Designation")).to_be_visible()
        context.close()
        print(f"{department} {width}px: all three views, daily details, three workbooks and report CSV/Excel/print passed",flush=True)


def check_combined_roster(browser):
    roster = [
        {**workers[0], "id": prefix + str(2000 + i).zfill(12), "employee_code": f"{i:04d}",
         "full_name": f"Pagination {'Keep' if i < 120 else 'Exclude'} {i:03d}", "status": "historical",
         "category": "worker", "structure": structure, "net": "100", "paid": None}
        for i in range(125)
    ]
    context = browser.new_context(viewport={"width": 1024, "height": 940}, accept_downloads=True)
    setup(context, scope={"combined_roster": roster})
    page = context.new_page()
    page.goto(local + "/site-office/salary", wait_until="domcontentloaded")
    page.get_by_role("textbox", name="Find employee").fill("Keep")
    page.get_by_label("Payroll status").select_option("historical")
    export = page.get_by_role("button", name="Download Combined Excel", exact=True)
    expect(export).to_be_enabled()
    with page.expect_download() as download:
        export.click()
    sheet = load_workbook(BytesIO(Path(download.value.path()).read_bytes())).active
    assert sheet.max_row == 125 and sheet["B124"].value == "0119"
    assert sheet["J125"].value == 120
    assert_fits(page, "combined export actions", 1024)
    context.close()

    context = browser.new_context()
    setup(context, scope={"combined_roster": roster[:2], "payroll_caps": ["view", "reports"]})
    page = context.new_page()
    page.goto(local + "/site-office/salary", wait_until="domcontentloaded")
    expect(page.get_by_role("button", name="Download Attendance Excel")).to_be_enabled()
    expect(page.get_by_role("button", name="Download Combined Excel")).to_have_count(0)
    context.close()
    print("Combined workbook includes 120 filtered workers across two pages and hides export without the grant", flush=True)


def check_import_selection(browser):
    work_date = "2025-12-12"
    roster = [
        {"id": prefix + str(i + 900).zfill(12), "code": f"WK-{i:03}", "name": f"Test Worker {i:03}",
         "staffType": "Rigger" if i % 2 else "Engineer"}
        for i in range(32)
    ]
    book = Workbook()
    book.active.append(["Employee ID", "Work Date", "Shift Type", "Regular Hours", "Attendance Status"])
    for i, person in enumerate(roster):
        book.active.append([person["code"], work_date, "Night Shift" if i % 2 else "Day Shift", 8, "present"])
    book.active.append([roster[0]["code"], work_date, "Day Shift", 8, "present"])
    book.active.append(["NO-MATCH", work_date, "Day Shift", 8, "present"])
    content = BytesIO()
    book.save(content)

    for width in (390, 768, 1440):
        context = browser.new_context(viewport={"width": width, "height": 900})
        setup(context, scope={"selection_roster": roster})
        page = context.new_page()
        page.goto(local + "/site-office/salary?history=true", wait_until="domcontentloaded")
        expect(page.get_by_role("button", name="Browse files")).to_be_enabled(timeout=25000)
        page.get_by_label("Month and year").fill("2025-12")
        page.locator('input[type=file][aria-label="Historical attendance workbook"]').set_input_files(
            {"name": "selection.xlsx", "mimeType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
             "buffer": content.getvalue()}
        )
        page.get_by_role("button", name="Prepare attendance preview").click()
        expect(page.get_by_role("button", name="Duplicates: 2")).to_be_visible()
        expect(page.get_by_role("button", name="Unmatched: 1")).to_be_visible()
        page.get_by_role("button", name="Duplicates: 2").click()
        expect(page.get_by_label("Validation status")).to_have_value("duplicates")
        expect(page.get_by_role("checkbox", name="Include row")).to_have_count(2)
        page.get_by_role("button", name="Total: 34").click()
        page.get_by_role("button", name="Deselect all records").click()
        page.get_by_label("Search records").fill("Test Worker")
        page.get_by_label("Shift", exact=True).select_option("night")
        page.get_by_label("Staff Type", exact=True).select_option("rigger")
        page.get_by_label("Work date", exact=True).select_option(work_date)
        page.get_by_role("button", name="Select all matching rows", exact=True).click()
        expect(page.get_by_text("34 total · 16 selected · 16 valid selected · 18 excluded")).to_be_visible()
        page.get_by_role("button", name="Next", exact=True).click()
        expect(page.get_by_role("checkbox", name="Include row")).to_have_count(1)
        expect(page.get_by_role("checkbox", name="Include row")).to_be_checked()
        page.get_by_label("Shift", exact=True).select_option("day")
        expect(page.get_by_text("16 selected outside the current filters.")).to_be_visible()
        page.get_by_label("Shift", exact=True).select_option("night")
        page.get_by_role("button", name="Deselect all matching rows").click()
        expect(page.get_by_text("34 total · 0 selected · 0 valid selected · 34 excluded")).to_be_visible()
        page.get_by_label("Search records").fill("")
        page.get_by_label("Shift", exact=True).select_option("")
        page.get_by_label("Staff Type", exact=True).select_option("")
        page.get_by_role("button", name="Select all matching rows", exact=True).click()
        page.get_by_role("button", name="Exclude all duplicate records").click()
        expect(page.get_by_text("34 total · 32 selected · 31 valid selected · 2 excluded")).to_be_visible()
        page.get_by_role("button", name="Select valid rows only").click()
        expect(page.get_by_text("34 total · 31 selected · 31 valid selected · 3 excluded")).to_be_visible()
        page.get_by_label("Selection", exact=True).select_option("excluded")
        expect(page.get_by_text("31 selected outside the current filters.")).to_be_visible()
        expect(page.get_by_role("checkbox", name="Include row")).to_have_count(3)
        assert_fits(page, "historical import selection", width)
        context.close()
        print(f"{width}px: filters, counters, cross-page selection and duplicate exclusion passed", flush=True)

with sync_playwright() as play:
    browser = play.chromium.launch(executable_path=os.environ.get("SIMEX_PAYROLL_CHROMIUM","/tmp/chromium"),
                                    args=["--no-sandbox","--disable-dev-shm-usage","--no-proxy-server"])
    if os.environ.get("SIMEX_MONTHLY_REGISTER_ONLY") == "1":
        check_monthly_register(browser)
        check_combined_roster(browser)
        browser.close()
        raise SystemExit(0)
    if os.environ.get("SIMEX_MANUAL_PERMISSIONS_ONLY") == "1":
        check_manual_permissions(browser)
        browser.close()
        raise SystemExit(0)
    if os.environ.get("SIMEX_IMPORT_SELECTION_ONLY") == "1":
        check_import_selection(browser)
        browser.close()
        raise SystemExit(0)
    if os.environ.get("SIMEX_IMPORT_ROUTES_ONLY") == "1":
        check_import_screens(browser)
        browser.close()
        raise SystemExit(0)
    if os.environ.get("SIMEX_PERMISSION_ROUTES_ONLY") == "1":
        check_permission_routes(browser)
        browser.close()
        raise SystemExit(0)
    if os.environ.get("SIMEX_EMPLOYEE_PROFILE_ONLY") == "1":
        check_employee_profiles(browser)
        browser.close()
        raise SystemExit(0)
    for width in widths:
        context = browser.new_context(viewport={"width":width,"height":980 if width>850 else 390 if width==850 else 844})
        setup(context)
        page = context.new_page()
        failures = []
        for name,(path,title) in (screens | (extra if width in (320,768,1440) and not baseline and not visual_only else {})).items():
            page.goto(local+path, wait_until="domcontentloaded", timeout=30000)
            if title:
                expect(page.get_by_role("heading",name=title,exact=True)).to_be_visible(timeout=20000)
            else:
                expect(page.locator("main h1").first).to_be_visible(timeout=20000)
            if name == "payroll":
                page.get_by_role("button",name="Monthly Salary",exact=True).click()
                expect(page.get_by_role("heading",name="Monthly payroll checklist")).to_be_visible()
            if snapshot and width in (390,1440) and name in screens:
                directory = Path(snapshot)
                directory.mkdir(parents=True,exist_ok=True)
                page.screenshot(path=directory/f"{name}-{width}.png",animations="disabled",full_page=True)
            if not baseline and name in screens:
                assert_workspace_metrics(page,name,width)
            if not baseline and not visual_only and width in (320, 768, 1440):
                if name == "attendance":
                    expect(page.get_by_text("Attendance blocked",exact=True)).to_be_visible()
                    page.get_by_role("button",name="QR scan",exact=True).click()
                    expect(page.get_by_role("button",name="Location must be verified first")).to_be_disabled()
                if name == "manual":
                    page.get_by_role("button",name="Select matching employees").click()
                    page.get_by_text("Shared hours and remarks",exact=True).click()
                    page.get_by_role("button",name="Use standard shift times").click()
                    page.get_by_role("textbox",name="Reason for the entry").fill("Verified against the team time sheet")
                    page.get_by_role("button",name="Review entries").click()
                    expect(page.get_by_text("Review 3 attendance entries below, then save.")).to_be_visible()
                    page.get_by_role("button",name="Save manual attendance").click()
                    expect(page.get_by_text("Saved 3 manual attendance entries.")).to_be_visible()
                if name == "payroll":
                    page.get_by_role("button",name="Overview",exact=True).click()
                    expect(page.get_by_role("button",name="Historical Salary",exact=False)).to_contain_text("28000")
                    page.get_by_role("button",name="Employee Salaries",exact=True).click()
                    page.get_by_role("button",name="Excel import",exact=True).click()
                    expect(page.get_by_text("Import Excel workbook",exact=True)).to_be_visible()
                if name == "employees":
                    page.get_by_role("button",name="Import Excel",exact=True).click()
                    dialog = page.get_by_role("dialog")
                    expect(dialog).to_be_visible()
                    assert dialog.evaluate("e=>e.getBoundingClientRect().right <= window.innerWidth")
                    page.keyboard.press("Escape")
                    expect(dialog).not_to_be_visible()
            try:
                assert_fits(page,name,width)
            except AssertionError as error:
                failures.append(str(error))
        if failures and not baseline:
            raise AssertionError("\n".join(failures))
        print(f"{width}px rendered workspace checks {'(baseline)' if baseline else 'passed'}", flush=True)
        for failure in failures:
            print(failure,flush=True)
        context.close()
    browser.close()
