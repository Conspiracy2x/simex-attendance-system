import io,json,os
from openpyxl import load_workbook
from playwright.sync_api import sync_playwright,expect

session=json.loads(os.environ["SIMEX_STAGE_BROWSER_SESSION"])
local="http://127.0.0.1:4173"
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ["SIMEX_PAYROLL_CHROMIUM"],args=["--no-sandbox"])
    for width,height in [(360,800),(1440,960)]:
        ctx=browser.new_context(viewport={"width":width,"height":height},accept_downloads=True)
        ctx.add_init_script("localStorage.setItem('sb-127-auth-token', "+json.dumps(json.dumps(session))+");")
        page=ctx.new_page()
        page.goto(local+"/site-office/salary",wait_until="domcontentloaded")
        expect(page.get_by_role("heading",name="Salary & Payroll")).to_be_visible(timeout=25000)
        page.locator("input[type=month]").fill("2020-11")
        page.get_by_role("button",name="Synthetic Staff",exact=False).click()
        expect(page.get_by_text("Paid payable",exact=True)).to_be_visible()
        expect(page.get_by_role("button",name="Print salary slip")).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
        page.evaluate("window.scrollTo(0,0)")
        page.screenshot(path=os.path.join(os.environ["SIMEX_PAYROLL_TOOL_DIR"],f"payroll-{width}.png"),full_page=True)
        page.get_by_role("button",name="Reports",exact=True).click()
        page.get_by_label("Payroll report type",exact=True).select_option("payments")
        expect(page.get_by_text("isolation-sample",exact=True)).to_be_visible()
        with page.expect_download(timeout=15000) as download:
            page.get_by_role("button",name="Download Excel").click()
        wb=load_workbook(io.BytesIO(download.value.path().read_bytes()))
        assert next(wb.active.values)[-1]=="Reference"
        assert "isolation-sample" in str(list(wb.active.values))
        page.get_by_role("button",name="Excel import",exact=True).click()
        page.get_by_text("Import Excel workbook",exact=True).click()
        with page.expect_download(timeout=15000) as template:
            page.get_by_role("button",name="Salary structure template").click()
        sheet=load_workbook(io.BytesIO(template.value.path().read_bytes()))
        assert sheet.sheetnames==["Salary Structures","Instructions"]
        assert len(list(sheet.active.values))==1
        if width==360:
            with page.expect_download(timeout=15000) as history_template:
                page.get_by_role("button",name="Salary history template").click()
            history=load_workbook(io.BytesIO(history_template.value.path().read_bytes()))
            assert next(history.active.values)[-1]=="Day 31"
            sheet.active.append(["S1-1","Synthetic Staff","Worker","Hourly",None,24000,240,30,8,None,None,None,None,None,None,"2021-01-01"])
            buf=io.BytesIO(); sheet.save(buf)
            page.locator("input[type=file]").set_input_files({"name":"synthetic.xlsx","mimeType":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","buffer":buf.getvalue()})
            expect(page.get_by_text("1 rows selected",exact=False)).to_be_visible(timeout=15000)
            page.get_by_text("I reviewed employee matches",exact=False).click()
            page.get_by_role("button",name="Confirm import").click()
            expect(page.get_by_text("Imported 1 salary records.")).to_be_visible(timeout=15000)
            page.get_by_role("button",name="Monthly payroll",exact=True).click()
            page.locator("input[type=month]").fill("2020-12")
            page.get_by_role("button",name="Generate all matching drafts").click()
            expect(page.get_by_text("1 drafts calculated. 0 failed.",exact=False)).to_be_visible(timeout=18000)
        page.goto(local+"/site-office/employees",wait_until="domcontentloaded")
        page.get_by_role("button",name="Synthetic Staff",exact=False).click(timeout=20000)
        dialog=page.get_by_role("dialog")
        dialog.get_by_role("button",name="Salary",exact=True).click()
        expect(dialog.get_by_text("Current salary structure",exact=True)).to_be_visible()
        expect(dialog.get_by_text("Monthly payroll history",exact=True)).to_be_visible()
        page.goto(local+"/site-office/sites",wait_until="domcontentloaded")
        page.get_by_role("button",name="New site").click(timeout=20000)
        dialog=page.get_by_role("dialog")
        expect(dialog.get_by_label("Search the map")).to_be_visible()
        expect(dialog.get_by_text("Circle around a point",exact=True)).to_be_visible()
        dialog.get_by_label("Search the map").fill("23.81, 90.41")
        dialog.get_by_label("Search the map").press("Enter")
        expect(dialog.get_by_text("Tap the map at the centre of the site",exact=True)).to_be_visible()
        page.goto(local+"/site-office/attendance",wait_until="domcontentloaded")
        expect(page.get_by_role("heading",name="Take attendance")).to_be_visible(timeout=20000)
        print(f"{width}px live API payroll, reports, Excel download, import UI plus site and attendance screens passed.",flush=True)
        ctx.close()
    browser.close()
