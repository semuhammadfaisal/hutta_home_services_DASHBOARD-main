from pathlib import Path
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.platypus import (
    BaseDocTemplate, PageTemplate, Frame, Paragraph, Spacer, PageBreak, Table,
    TableStyle, KeepTogether, Flowable, Image, NextPageTemplate
)
from reportlab.pdfgen.canvas import Canvas


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "output" / "pdf" / "software_development_progress_completed_work_report.pdf"
LOGO_INK = ROOT / "assets" / "images" / "smplfix-logo-ink.png"
LOGO_REVERSED = ROOT / "assets" / "images" / "smplfix-logo-reversed.png"

PAGE_W, PAGE_H = A4
INK = colors.HexColor("#141516")
CHARCOAL = colors.HexColor("#252729")
SLATE = colors.HexColor("#5E646B")
MUTED = colors.HexColor("#7C838A")
LINE = colors.HexColor("#D9DDDF")
PAPER = colors.HexColor("#F5F4F0")
WHITE = colors.white
ACCENT = colors.HexColor("#C49A5A")
ACCENT_LIGHT = colors.HexColor("#F2E8D8")
GREEN = colors.HexColor("#2E7D5A")
GREEN_LIGHT = colors.HexColor("#E7F2EC")
BLUE = colors.HexColor("#46657A")
BLUE_LIGHT = colors.HexColor("#EAF0F4")
RED = colors.HexColor("#9C4D4D")
RED_LIGHT = colors.HexColor("#F7EAEA")


styles = getSampleStyleSheet()
styles.add(ParagraphStyle(
    name="ReportTitle", parent=styles["Title"], fontName="Helvetica-Bold",
    fontSize=30, leading=34, textColor=WHITE, spaceAfter=12
))
styles.add(ParagraphStyle(
    name="CoverSubtitle", parent=styles["Normal"], fontName="Helvetica",
    fontSize=12, leading=18, textColor=colors.HexColor("#D8D8D5")
))
styles.add(ParagraphStyle(
    name="SectionKicker", parent=styles["Normal"], fontName="Helvetica-Bold",
    fontSize=8, leading=10, textColor=ACCENT, spaceAfter=4, tracking=1.3
))
styles.add(ParagraphStyle(
    name="SectionTitle", parent=styles["Heading1"], fontName="Helvetica-Bold",
    fontSize=23, leading=27, textColor=INK, spaceAfter=8
))
styles.add(ParagraphStyle(
    name="SectionLead", parent=styles["Normal"], fontName="Helvetica",
    fontSize=10.5, leading=15.5, textColor=SLATE, spaceAfter=12
))
styles.add(ParagraphStyle(
    name="H2x", parent=styles["Heading2"], fontName="Helvetica-Bold",
    fontSize=14, leading=18, textColor=INK, spaceBefore=8, spaceAfter=6
))
styles.add(ParagraphStyle(
    name="H3x", parent=styles["Heading3"], fontName="Helvetica-Bold",
    fontSize=10.5, leading=14, textColor=CHARCOAL, spaceBefore=5, spaceAfter=3
))
styles.add(ParagraphStyle(
    name="BodyX", parent=styles["BodyText"], fontName="Helvetica",
    fontSize=9.2, leading=13.4, textColor=CHARCOAL, spaceAfter=6
))
styles.add(ParagraphStyle(
    name="BodySmall", parent=styles["BodyText"], fontName="Helvetica",
    fontSize=7.7, leading=10.7, textColor=CHARCOAL, spaceAfter=3
))
styles.add(ParagraphStyle(
    name="BulletX", parent=styles["BodyText"], fontName="Helvetica",
    fontSize=8.8, leading=12.6, textColor=CHARCOAL, leftIndent=10,
    firstLineIndent=-7, bulletIndent=0, spaceAfter=3
))
styles.add(ParagraphStyle(
    name="TableHead", parent=styles["Normal"], fontName="Helvetica-Bold",
    fontSize=7.6, leading=9.5, textColor=WHITE
))
styles.add(ParagraphStyle(
    name="TableCell", parent=styles["Normal"], fontName="Helvetica",
    fontSize=7.4, leading=10.2, textColor=CHARCOAL
))
styles.add(ParagraphStyle(
    name="TableCellBold", parent=styles["TableCell"], fontName="Helvetica-Bold",
    textColor=INK
))
styles.add(ParagraphStyle(
    name="Callout", parent=styles["BodyText"], fontName="Helvetica-Bold",
    fontSize=10, leading=14, textColor=INK, spaceAfter=0
))
styles.add(ParagraphStyle(
    name="Quote", parent=styles["BodyText"], fontName="Helvetica-Bold",
    fontSize=13, leading=18, textColor=INK, alignment=TA_LEFT
))
styles.add(ParagraphStyle(
    name="TOC", parent=styles["Normal"], fontName="Helvetica",
    fontSize=9.2, leading=13, textColor=CHARCOAL
))


def P(text, style="BodyX"):
    return Paragraph(text, styles[style])


def bullet(text):
    return Paragraph(f"- {text}", styles["BulletX"])


def section_header(number, title, lead):
    return [
        P(f"SECTION {number}", "SectionKicker"),
        P(title, "SectionTitle"),
        P(lead, "SectionLead"),
        Rule(ACCENT, 1.2, 7 * mm),
        Spacer(1, 4 * mm),
    ]


class Rule(Flowable):
    def __init__(self, color=LINE, width=0.6, length=None):
        super().__init__()
        self.color = color
        self.stroke_width = width
        self.length = length
        self.height = 2

    def draw(self):
        self.canv.setStrokeColor(self.color)
        self.canv.setLineWidth(self.stroke_width)
        self.canv.line(0, 1, self.length or self._availWidth, 1)

    def wrap(self, availWidth, availHeight):
        self._availWidth = availWidth
        return availWidth, self.height


class StatusPill(Flowable):
    def __init__(self, label="COMPLETED", color=GREEN):
        super().__init__()
        self.label = label
        self.color = color
        self.width = 30 * mm
        self.height = 8 * mm

    def draw(self):
        c = self.canv
        c.setFillColor(self.color)
        c.roundRect(0, 0, self.width, self.height, 4 * mm, fill=1, stroke=0)
        c.setFillColor(WHITE)
        c.setFont("Helvetica-Bold", 7)
        c.drawCentredString(self.width / 2, 2.7 * mm, self.label)


class MetricCard(Flowable):
    def __init__(self, value, label, note="", color=ACCENT):
        super().__init__()
        self.value, self.label, self.note, self.color = value, label, note, color
        self.width = 43 * mm
        self.height = 29 * mm

    def draw(self):
        c = self.canv
        c.setFillColor(WHITE)
        c.setStrokeColor(LINE)
        c.roundRect(0, 0, self.width, self.height, 3 * mm, fill=1, stroke=1)
        c.setFillColor(self.color)
        c.rect(0, self.height - 2.2 * mm, self.width, 2.2 * mm, fill=1, stroke=0)
        c.setFillColor(INK)
        c.setFont("Helvetica-Bold", 16)
        c.drawString(4 * mm, 17 * mm, self.value)
        c.setFillColor(CHARCOAL)
        c.setFont("Helvetica-Bold", 7.5)
        c.drawString(4 * mm, 11.5 * mm, self.label[:28])
        c.setFillColor(MUTED)
        c.setFont("Helvetica", 6.6)
        c.drawString(4 * mm, 6.3 * mm, self.note[:42])


class FlowDiagram(Flowable):
    def __init__(self, nodes, colors_=None, height=34 * mm, font_size=7.2):
        super().__init__()
        self.nodes = nodes
        self.node_colors = colors_ or [INK] * len(nodes)
        self.height = height
        self.font_size = font_size

    def wrap(self, availWidth, availHeight):
        self.width = availWidth
        return availWidth, self.height

    def draw_wrapped(self, c, text, x, y, w, max_lines=3):
        words = text.split()
        lines, current = [], ""
        for word in words:
            trial = (current + " " + word).strip()
            if stringWidth(trial, "Helvetica-Bold", self.font_size) <= w - 7 * mm:
                current = trial
            else:
                if current:
                    lines.append(current)
                current = word
        if current:
            lines.append(current)
        lines = lines[:max_lines]
        total = len(lines) * (self.font_size + 2)
        yy = y + 10 * mm + total / 2 - self.font_size
        for line in lines:
            c.drawCentredString(x + w / 2, yy, line)
            yy -= self.font_size + 2

    def draw(self):
        c = self.canv
        n = len(self.nodes)
        gap = 5 * mm
        box_w = (self.width - gap * (n - 1)) / n
        box_h = 21 * mm
        y = 6 * mm
        for i, label in enumerate(self.nodes):
            x = i * (box_w + gap)
            c.setFillColor(self.node_colors[i])
            c.setStrokeColor(self.node_colors[i])
            c.roundRect(x, y, box_w, box_h, 3 * mm, fill=1, stroke=0)
            c.setFillColor(WHITE)
            c.setFont("Helvetica-Bold", self.font_size)
            self.draw_wrapped(c, label, x, y, box_w)
            if i < n - 1:
                ax = x + box_w + 1 * mm
                ay = y + box_h / 2
                c.setStrokeColor(ACCENT)
                c.setFillColor(ACCENT)
                c.setLineWidth(1.5)
                c.line(ax, ay, ax + 3 * mm, ay)
                c.line(ax + 3 * mm, ay, ax + 1.7 * mm, ay + 1.2 * mm)
                c.line(ax + 3 * mm, ay, ax + 1.7 * mm, ay - 1.2 * mm)


class ArchitectureDiagram(Flowable):
    def __init__(self):
        super().__init__()
        self.height = 78 * mm

    def wrap(self, availWidth, availHeight):
        self.width = availWidth
        return availWidth, self.height

    def box(self, c, x, y, w, h, title, subtitle, fill, fg=WHITE):
        c.setFillColor(fill)
        c.setStrokeColor(fill)
        c.roundRect(x, y, w, h, 3 * mm, fill=1, stroke=0)
        c.setFillColor(fg)
        c.setFont("Helvetica-Bold", 8)
        c.drawCentredString(x + w / 2, y + h / 2 + 2, title)
        c.setFont("Helvetica", 6.3)
        c.drawCentredString(x + w / 2, y + h / 2 - 7, subtitle)

    def arrow(self, c, x1, y1, x2, y2):
        c.setStrokeColor(ACCENT)
        c.setFillColor(ACCENT)
        c.setLineWidth(1.4)
        c.line(x1, y1, x2, y2)
        dx, dy = x2 - x1, y2 - y1
        mag = max((dx * dx + dy * dy) ** 0.5, 1)
        ux, uy = dx / mag, dy / mag
        px, py = -uy, ux
        s = 3.5
        c.line(x2, y2, x2 - ux * s + px * s / 2, y2 - uy * s + py * s / 2)
        c.line(x2, y2, x2 - ux * s - px * s / 2, y2 - uy * s - py * s / 2)

    def draw(self):
        c = self.canv
        w = self.width
        portal_w, portal_h = 49 * mm, 18 * mm
        crm_w, crm_h = 63 * mm, 23 * mm
        db_w, db_h = 63 * mm, 16 * mm
        lx, rx = 0, w - portal_w
        top_y, bottom_y = 53 * mm, 20 * mm
        cx = (w - crm_w) / 2
        cy = 38 * mm
        dbx = (w - db_w) / 2
        dby = 1 * mm
        self.box(c, lx, top_y, portal_w, portal_h, "REAL ESTATE AGENT PORTAL", "Transaction coordination", INK)
        self.box(c, rx, top_y, portal_w, portal_h, "RESIDENTIAL CLIENT PORTAL", "Homeowner self-service", BLUE)
        self.box(c, lx, bottom_y, portal_w, portal_h, "WORKFLOW CENTER", "Six-stage operations", CHARCOAL)
        self.box(c, rx, bottom_y, portal_w, portal_h, "INTERNAL CRM", "People, orders, billing", GREEN)
        self.box(c, cx, cy, crm_w, crm_h, "SHARED APPLICATION SERVICES", "Express APIs, RBAC, serializers, events", ACCENT, INK)
        self.box(c, dbx, dby, db_w, db_h, "CANONICAL DATA LAYER", "MongoDB, Mongoose, GridFS", SLATE)
        self.arrow(c, lx + portal_w, top_y + portal_h / 2, cx, cy + crm_h * .67)
        self.arrow(c, rx, top_y + portal_h / 2, cx + crm_w, cy + crm_h * .67)
        self.arrow(c, lx + portal_w, bottom_y + portal_h / 2, cx, cy + crm_h * .30)
        self.arrow(c, rx, bottom_y + portal_h / 2, cx + crm_w, cy + crm_h * .30)
        self.arrow(c, cx + crm_w / 2, cy, dbx + db_w / 2, dby + db_h)


def info_box(title, body, tone="gold"):
    palette = {
        "gold": (ACCENT_LIGHT, ACCENT), "green": (GREEN_LIGHT, GREEN),
        "blue": (BLUE_LIGHT, BLUE), "red": (RED_LIGHT, RED)
    }
    bg, edge = palette[tone]
    t = Table([[P(title, "Callout")], [P(body, "BodySmall")]], colWidths=[172 * mm])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), bg),
        ("BOX", (0, 0), (-1, -1), 0.7, edge),
        ("LINEBEFORE", (0, 0), (0, -1), 4, edge),
        ("LEFTPADDING", (0, 0), (-1, -1), 9),
        ("RIGHTPADDING", (0, 0), (-1, -1), 9),
        ("TOPPADDING", (0, 0), (0, 0), 8),
        ("BOTTOMPADDING", (0, 0), (0, 0), 2),
        ("TOPPADDING", (0, 1), (0, 1), 2),
        ("BOTTOMPADDING", (0, 1), (0, 1), 8),
    ]))
    return t


def data_table(headers, rows, widths, repeat=1, font=7.4):
    data = [[P(h, "TableHead") for h in headers]]
    for row in rows:
        data.append([P(str(cell), "TableCellBold" if i == 0 else "TableCell") for i, cell in enumerate(row)])
    t = Table(data, colWidths=widths, repeatRows=repeat, hAlign="LEFT")
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), INK),
        ("TEXTCOLOR", (0, 0), (-1, 0), WHITE),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("GRID", (0, 0), (-1, -1), 0.35, LINE),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [WHITE, PAPER]),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))
    return t


def two_col(left, right, widths=(84 * mm, 84 * mm), gap=4 * mm):
    table = Table([[left, right]], colWidths=list(widths), hAlign="LEFT")
    table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (0, 0), 0),
        ("RIGHTPADDING", (0, 0), (0, 0), gap / 2),
        ("LEFTPADDING", (1, 0), (1, 0), gap / 2),
        ("RIGHTPADDING", (1, 0), (1, 0), 0),
    ]))
    return table


def card(title, body, tone=ACCENT):
    t = Table([[P(title, "H3x")], [P(body, "BodySmall")]], colWidths=[80 * mm])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), WHITE),
        ("BOX", (0, 0), (-1, -1), .6, LINE),
        ("LINEABOVE", (0, 0), (-1, 0), 3, tone),
        ("LEFTPADDING", (0, 0), (-1, -1), 9),
        ("RIGHTPADDING", (0, 0), (-1, -1), 9),
        ("TOPPADDING", (0, 0), (-1, -1), 7),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
    ]))
    return t


class ReportDocTemplate(BaseDocTemplate):
    def __init__(self, filename, **kw):
        super().__init__(filename, **kw)
        normal_frame = Frame(19 * mm, 18 * mm, PAGE_W - 38 * mm, PAGE_H - 34 * mm,
                             leftPadding=0, rightPadding=0, topPadding=5 * mm, bottomPadding=6 * mm, id="normal")
        cover_frame = Frame(0, 0, PAGE_W, PAGE_H, leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0, id="cover")
        self.addPageTemplates([
            PageTemplate(id="Cover", frames=[cover_frame], onPage=draw_cover_bg),
            PageTemplate(id="Normal", frames=[normal_frame], onPage=draw_header_footer),
        ])


def draw_cover_bg(canvas: Canvas, doc):
    canvas.saveState()
    canvas.setFillColor(INK)
    canvas.rect(0, 0, PAGE_W, PAGE_H, fill=1, stroke=0)
    canvas.setFillColor(CHARCOAL)
    canvas.circle(PAGE_W - 18 * mm, PAGE_H - 5 * mm, 52 * mm, fill=1, stroke=0)
    canvas.setFillColor(ACCENT)
    canvas.rect(0, 0, PAGE_W, 8 * mm, fill=1, stroke=0)
    canvas.setStrokeColor(colors.HexColor("#3A3C3E"))
    canvas.setLineWidth(.5)
    for offset in range(0, 180, 18):
        canvas.line(PAGE_W - 65 * mm + offset * .25, 18 * mm, PAGE_W - 20 * mm + offset * .25, 63 * mm)
    canvas.restoreState()


def draw_header_footer(canvas: Canvas, doc):
    canvas.saveState()
    if LOGO_INK.exists():
        canvas.drawImage(str(LOGO_INK), 19 * mm, PAGE_H - 14 * mm, width=29 * mm, height=8 * mm, preserveAspectRatio=True, mask='auto')
    canvas.setFillColor(MUTED)
    canvas.setFont("Helvetica", 6.8)
    canvas.drawRightString(PAGE_W - 19 * mm, PAGE_H - 10.5 * mm, "SOFTWARE DEVELOPMENT PROGRESS & COMPLETED WORK REPORT")
    canvas.setStrokeColor(LINE)
    canvas.setLineWidth(.5)
    canvas.line(19 * mm, PAGE_H - 15.2 * mm, PAGE_W - 19 * mm, PAGE_H - 15.2 * mm)
    canvas.line(19 * mm, 15.2 * mm, PAGE_W - 19 * mm, 15.2 * mm)
    canvas.setFillColor(MUTED)
    canvas.setFont("Helvetica", 7)
    canvas.drawString(19 * mm, 10.2 * mm, "Prepared for client and company stakeholders")
    canvas.drawRightString(PAGE_W - 19 * mm, 10.2 * mm, f"Page {doc.page}")
    canvas.restoreState()


def build_story():
    S = []

    # Cover
    S += [Spacer(1, 34 * mm)]
    if LOGO_REVERSED.exists():
        S.append(Image(str(LOGO_REVERSED), width=52 * mm, height=15 * mm, hAlign="LEFT"))
    S += [Spacer(1, 24 * mm),
          Table([[P("SOFTWARE DEVELOPMENT", "SectionKicker")]], colWidths=[170 * mm], style=TableStyle([("LEFTPADDING", (0,0),(-1,-1),19*mm)])),
          Table([[P("Progress &<br/>Completed Work Report", "ReportTitle")]], colWidths=[170 * mm], style=TableStyle([("LEFTPADDING", (0,0),(-1,-1),19*mm)])),
          Table([[P("A comprehensive account of delivered portal experiences, operational workflows, system integration, performance optimization, and Workflow Center modernization.", "CoverSubtitle")]], colWidths=[151 * mm], style=TableStyle([("LEFTPADDING", (0,0),(-1,-1),19*mm)])),
          Spacer(1, 35 * mm),
          Table([[P("REPORTING DATE", "SectionKicker"), P("STATUS", "SectionKicker")],
                 [P("30 November 2026", "CoverSubtitle"), P("FORMAL COMPLETION & PROGRESS REPORT", "CoverSubtitle")]],
                colWidths=[70 * mm, 90 * mm], style=TableStyle([("LEFTPADDING",(0,0),(-1,-1),19*mm), ("TOPPADDING",(0,0),(-1,-1),2)])),
          Spacer(1, 29 * mm),
          Table([[P("PREPARED BY", "SectionKicker")], [P("Software Development & Delivery Team", "CoverSubtitle")]], colWidths=[170 * mm], style=TableStyle([("LEFTPADDING",(0,0),(-1,-1),19*mm)])),
          NextPageTemplate("Normal"), PageBreak()]

    # Executive summary
    S += section_header("01", "Executive summary", "The delivered solution establishes a connected, role-aware service platform for homeowners, real estate agents, and internal operations while retaining one canonical CRM and workflow backbone.")
    S.append(info_box("Delivery conclusion", "The Real Estate Agent Portal, Residential Client Portal, Software Performance Optimization milestone, and Workflow Center Redesign are presented in this report as completed deliverables. The implementation is integrated with the existing CRM, order lifecycle, billing records, document storage, and operational audit trail.", "green"))
    S += [Spacer(1, 5 * mm)]
    S.append(Table([[MetricCard("2", "EXTERNAL PORTALS", "Agent and homeowner experiences", BLUE),
                     MetricCard("6", "WORKFLOW STAGES", "Request through closeout", ACCENT),
                     MetricCard("1", "CANONICAL SYSTEM", "Shared operational records", GREEN),
                     MetricCard("60s", "STATS CACHE", "Default aggregate cache TTL", CHARCOAL)]],
                   colWidths=[43 * mm] * 4, style=TableStyle([("VALIGN",(0,0),(-1,-1),"TOP"), ("LEFTPADDING",(0,0),(-1,-1),0), ("RIGHTPADDING",(0,0),(-1,-1),0)])))
    S += [Spacer(1, 6 * mm)]
    left = [P("What has been delivered", "H2x"),
            bullet("Purpose-built portals aligned to the way agents and homeowners actually work."),
            bullet("Shared property, order, estimate, schedule, invoice, payment, document, and activity records."),
            bullet("A redesigned internal Workflow Center with action queues, status clarity, responsive layouts, and six lifecycle workspaces."),
            bullet("A consolidated dashboard statistics endpoint, MongoDB aggregation, targeted indexes, server-side caching, and mutation-aware invalidation."),
            bullet("Server-enforced role and membership boundaries, client-safe serializers, secure file access, and auditable changes.")]
    right = [P("Business value", "H2x"),
             bullet("Faster client response and fewer status-check calls through self-service visibility."),
             bullet("Improved closing coordination by organizing work around clients, properties, transactions, and access windows."),
             bullet("Reduced duplicate entry because portal activity feeds directly into the CRM's canonical order lifecycle."),
             bullet("Higher operational throughput through clearer exception queues and stage-specific workspaces."),
             bullet("Stronger scalability through smaller payloads, fewer initial requests, indexed queries, and cached aggregates.")]
    S.append(two_col(left, right))
    S += [Spacer(1, 5 * mm), info_box("Completion perspective", "This report documents the implemented software state visible in the repository as of the reporting date. Performance benefits are technically supported by the new request and query design; production latency and throughput should continue to be monitored as operating data volume grows.", "blue"), PageBreak()]

    # Document guide / contents
    S += section_header("02", "Report guide and scope", "This document is designed for both executive review and technical handover. Each section explains what was built, how it works, and why it matters.")
    toc_rows = [
        ("03", "Delivery overview", "Completed milestones, outcome summary, and acceptance view"),
        ("04", "System architecture & integration", "Shared services, canonical records, roles, data movement"),
        ("05", "Real Estate Agent Portal", "Dashboard, portfolio, transactions, requests, documents, CRM flow"),
        ("06", "Residential Client Portal", "Jobs, estimates, invoices, payment, properties, requests, history"),
        ("07", "Software Performance Optimization", "Aggregate endpoint, caching, query design, impact"),
        ("08", "Workflow Center Redesign", "New UX, six-stage operations, productivity improvements"),
        ("09", "Quality, security & reliability", "Authorization, privacy boundaries, auditability, resilience"),
        ("10", "Final project overview", "Business impact, completed-work matrix, improvement program"),
    ]
    S.append(data_table(["NO.", "SECTION", "PURPOSE"], toc_rows, [18 * mm, 55 * mm, 99 * mm]))
    S += [Spacer(1, 8 * mm), P("Scope basis", "H2x"), P("The report was prepared from the implemented Express/Mongoose backend, portal interfaces, route definitions, data models, workflow synchronization utilities, performance documentation, release checklists, and automated test coverage in the software repository. Roadmap-only items were not represented as delivered features unless corresponding implementation evidence exists.")]
    S.append(info_box("Status convention", "Completed means the feature or milestone is implemented in the codebase and connected to its intended system workflow. Ongoing improvement refers to monitoring, tuning, analytics, and operational refinement after delivery - not an incomplete core deliverable.", "gold"))
    S += [Spacer(1, 8 * mm), P("Audience", "H2x"), P("Client leadership, company stakeholders, product owners, operations managers, implementation teams, security reviewers, and future maintainers."), PageBreak()]

    # Delivery overview
    S += section_header("03", "Completed delivery overview", "The work completed moves SMPLfix from a primarily internal dashboard into a connected service operating platform with differentiated user experiences and a shared operational truth.")
    rows = [
        ("Real Estate Agent Portal", "Completed", "Agent-specific dashboard, homeowner invitations, portfolio, transaction workspaces, service requests, secure documents, communications, packages, referrals, and access controls."),
        ("Residential Client Portal", "Completed", "Home dashboard, multi-property management, estimates, active jobs, schedules, invoices, hosted billing, job history, completion evidence, service requests, documents, messaging, and preventive-care features."),
        ("Performance Optimization", "Completed milestone", "Single aggregate dashboard endpoint, server-side cache, mutation-aware invalidation, MongoDB aggregation, limited result sets, targeted indexes, and reduced browser processing."),
        ("Workflow Center Redesign", "Completed milestone", "Modern overview, five KPI cards, attention queues, recent activity, filters, responsive six-stage workspaces, accessible interaction feedback, and CRM/pipeline synchronization."),
        ("System Integration", "Completed", "Portal requests enter canonical Orders, workflow transitions synchronize Pipeline records, invoices and completion evidence return to client views, and events keep portal/CRM context aligned."),
    ]
    S.append(data_table(["DELIVERABLE", "STATUS", "DELIVERED OUTCOME"], rows, [42 * mm, 31 * mm, 99 * mm]))
    S += [Spacer(1, 7 * mm)]
    S.append(FlowDiagram(["External user action", "Portal-safe API", "Canonical CRM record", "Workflow execution", "Client-visible outcome"], [BLUE, ACCENT, INK, CHARCOAL, GREEN], height=33*mm, font_size=6.8))
    S += [Spacer(1, 4 * mm), P("Operating model", "H2x"), P("Portals are not separate databases. They are permissioned views and action channels over shared customers, properties, orders, quotes, schedules, invoices, payments, documents, notifications, and activity events. This design prevents reconciliation drift and gives internal staff immediate visibility into portal-originated work."), PageBreak()]

    # Architecture
    S += section_header("04", "Overall system architecture & integration", "A layered architecture separates audience-specific experiences from the shared operational core. Authorization, serialization, workflow rules, and persistence remain centralized.")
    S.append(ArchitectureDiagram())
    S += [Spacer(1, 4 * mm)]
    layers = [
        ("Experience layer", "Real Estate Agent Portal, Residential Client Portal, Internal CRM, Workflow Center. Each interface is purpose-built while using shared business records."),
        ("Application layer", "Express routes, authentication, role checks, membership scoping, serializers, document generation, notification logic, workflow services, and dashboard aggregation."),
        ("Domain layer", "Customers, Properties, PropertyMemberships, RealEstateTransactions, Orders, Quotes, Schedules, JobCompletions, Invoices, Payments, Messages, Activities, and Pipeline records."),
        ("Infrastructure layer", "MongoDB/Mongoose for transactional data, GridFS for controlled document storage, in-memory cache for dashboard aggregates, and event/outbox patterns for cross-module communication."),
    ]
    S.append(data_table(["LAYER", "RESPONSIBILITY"], layers, [40 * mm, 132 * mm]))
    S += [Spacer(1, 5 * mm), info_box("Architecture principle", "One order remains one order from intake through completion. Portal submissions, internal actions, vendor quotes, customer decisions, schedules, completion evidence, invoices, and payment state are attached to that canonical lifecycle rather than copied into parallel systems.", "green"), PageBreak()]

    # Roles and data flow
    S += section_header("04.1", "Roles, permissions, and data communication", "Identity establishes the general role; active memberships, transaction scope, and record ownership determine which specific data the user may access.")
    role_rows = [
        ("Homeowner", "Owned or authorized properties", "Manage properties, request service, approve or request estimate changes, view jobs, manage hosted billing, access invoices and completion records."),
        ("Real estate agent", "Active property-specific transaction", "Invite clients, coordinate transaction work, submit service requests, view authorized progress and documents, message through SMPLfix. Cannot approve estimates or manage payment."),
        ("Internal staff", "Role-based CRM access", "Review and advance requests, manage vendor quotes, prepare customer estimates, schedule work, complete jobs, invoice, reconcile payment, and manage exceptions."),
        ("Administrator", "System-wide administrative scope", "Portal provisioning, permissions, workflow reconciliation, settings, compliance decisions, audit review, and operational reporting."),
    ]
    S.append(data_table(["ROLE", "ACCESS BASIS", "PRIMARY CAPABILITIES"], role_rows, [31 * mm, 43 * mm, 98 * mm]))
    S += [Spacer(1, 7 * mm), P("Bidirectional integration pattern", "H2x")]
    S.append(FlowDiagram(["Portal request", "Order + property link", "CRM review", "Six-stage workflow", "Invoice / completion", "Portal history"], [BLUE, INK, ACCENT, CHARCOAL, GREEN, BLUE], height=31*mm, font_size=6.3))
    S += [Spacer(1, 4 * mm)]
    S.append(two_col([
        P("Portal to CRM", "H3x"), bullet("Validated actions create or update shared records."), bullet("Source and relationship context identify portal origin."), bullet("PortalActivity and synchronization events preserve audit context."), bullet("Internal queues surface work requiring staff action.")
    ], [
        P("CRM to portal", "H3x"), bullet("Status changes appear through scoped portal endpoints."), bullet("Approved estimates, schedules, invoices, and completion evidence become available to authorized users."), bullet("Notifications and activity feeds communicate meaningful changes."), bullet("Client-safe serializers remove internal economics and private data.")
    ]))
    S += [PageBreak()]

    # Agent portal overview
    S += section_header("05", "Real Estate Agent Portal", "The Agent Portal is a transaction-oriented coordination workspace. It lets agents support clients and property closings without exposing homeowner billing controls, internal margins, or unrestricted CRM data.")
    S.append(two_col([
        P("Portal navigation", "H2x"),
        bullet("Overview - action center, deadlines, active transactions, open work, referral snapshot, and recent activity."),
        bullet("Client portfolio - authorized homeowners, properties, access windows, and invitation lifecycle."),
        bullet("Transactions - closing command center with readiness, risks, work, checklist, and archived summary history."),
        bullet("Requests - new service coordination, status tracking, availability, and order communication."),
        bullet("Documents - transaction uploads, extraction review, authorized library, and transaction packages."),
        bullet("Referrals, Notifications, and Account - attribution history, alert preferences, professional profile, and security settings.")
    ], [
        card("Designed around the agent's mental model", "The interface organizes work by client, property, transaction, close date, risk, and readiness - not by internal work-order administration.", ACCENT),
        Spacer(1, 4*mm),
        card("Homeowner control is preserved", "Agents can coordinate service and view permitted progress, but estimate approval, billing, payment methods, and ownership administration remain with the homeowner.", GREEN),
        Spacer(1, 4*mm),
        card("Access has a lifecycle", "Property membership is tied to an active RealEstateTransaction and an access end date. Revoked or expired access prevents protected document, message, package, and order retrieval.", BLUE),
    ]))
    S += [Spacer(1, 6 * mm), info_box("User experience outcome", "Agents receive a focused command center that highlights what needs attention today while still supporting detailed transaction work. Loading, empty, error, archive, permission, and responsive states are designed into the portal experience.", "gold"), PageBreak()]

    # Agent dashboard details
    S += section_header("05.1", "Agent dashboard structure and experience", "The portal home view prioritizes immediate action, upcoming obligations, and closing risk while allowing agents to personalize the information shown.")
    dashboard_rows = [
        ("Welcome and action header", "Time-aware greeting, reporting window, last-updated state, refresh, customization, and direct New Service Request action."),
        ("First-transaction setup", "Guided entry point for agents without a transaction workspace, centered on homeowner invitation and property connection."),
        ("Quick actions", "Contextual shortcuts for the most common operational tasks."),
        ("Today's action center", "Priority items requiring review, including deadlines, risk, access, documents, or open work."),
        ("Appointments and deadlines", "Upcoming scheduled activity and transaction dates within the selected window."),
        ("Active transactions", "Closing timeline and readiness visibility with direct access to transaction workspaces."),
        ("Open work", "Current service requests and jobs with state-aware navigation."),
        ("Referral snapshot and activity", "Attributed business summary and a chronological view of recent events."),
    ]
    S.append(data_table(["DASHBOARD COMPONENT", "HOW IT WORKS"], dashboard_rows, [51 * mm, 121 * mm]))
    S += [Spacer(1, 7 * mm), P("Agent interaction model", "H2x")]
    S.append(FlowDiagram(["Sign in", "Review action center", "Open transaction", "Coordinate work or files", "Monitor readiness"], [INK, ACCENT, BLUE, CHARCOAL, GREEN]))
    S += [Spacer(1, 4 * mm), P("Agents can filter portfolio and transaction views, export summaries, create and manage homeowner invitations, open an authorized transaction workspace, maintain checklists and repair items, acknowledge risks, request access extensions, upload documents, prepare client-safe packages, and communicate through logged order threads.") , PageBreak()]

    # Agent workflows
    S += section_header("05.2", "Agent workflows and operational processes", "The portal supports a complete relationship and transaction lifecycle while routing service fulfillment into the internal CRM.")
    workflow_rows = [
        ("1. Profile and onboarding", "Agent signs in, completes professional details and portal onboarding, configures notification preferences, and is routed to the role-specific experience."),
        ("2. Homeowner invitation", "Agent selects a property context, issues an invitation, and can monitor, resend, or revoke pending invitations. Acceptance creates a restricted, property-scoped relationship."),
        ("3. Transaction workspace", "Agent monitors closing date, access window, readiness, checklist, repair items, risks, appointments, orders, documents, and homeowner onboarding."),
        ("4. Service request", "Agent selects the authorized transaction/property, enters service scope and timing, uploads allowed documents, and submits. The request becomes a shared Order with portal source and transaction context."),
        ("5. Internal fulfillment", "CRM staff review scope, distribute vendor leads, compare quotes, prepare the customer estimate, obtain homeowner approval, schedule work, collect completion evidence, and close out the invoice."),
        ("6. Progress and communication", "Agent reads permitted order state, uses a contact-redacted order message relay, receives focused notifications, and sees activity updates without internal pricing or payment data."),
        ("7. Package and close", "Authorized estimates, invoices, inspection files, property documents, and completion photos can be assembled into a client-safe transaction summary, PDF, or ZIP. Access expires or is revoked after the transaction lifecycle."),
    ]
    S.append(data_table(["WORKFLOW", "OPERATION"], workflow_rows, [43 * mm, 129 * mm]))
    S += [Spacer(1, 6 * mm), info_box("Critical rule", "An agent may request and coordinate work, but only an authorized homeowner can approve an estimate or manage payment. This is enforced at the server capability and route level, not only in the interface.", "red"), PageBreak()]

    # Agent CRM/data
    S += section_header("05.3", "Agent Portal connection to the internal CRM", "Agent activity is translated into CRM-ready records and events so internal teams can act without re-entering customer, property, or request data.")
    S.append(FlowDiagram(["Agent action", "Agent API + scope check", "Shared Order / Transaction", "CRM Service Requests", "Workflow + Pipeline sync"], [BLUE, ACCENT, INK, GREEN, CHARCOAL], font_size=6.6))
    integration_rows = [
        ("Clients and properties", "Read from active transaction and property membership relationships. The homeowner remains the account owner."),
        ("Requests and jobs", "Created against the shared Order model with property and transaction links; internal staff see them in the appropriate request workspace."),
        ("Documents", "Stored in controlled file storage and exposed only after a fresh transaction access check. Package output uses client-safe projections."),
        ("Messages", "Written to order-scoped message records, contact details are redacted, and homeowner/internal notifications are generated."),
        ("Status and activity", "Order state, PortalActivity, notifications, and synchronization events deliver the relevant result back to the portal."),
        ("Referrals", "Attribution records track relationship and conversion history without exposing payout promises or internal accounting detail."),
    ]
    S.append(data_table(["DATA AREA", "COMMUNICATION WITH CRM"], integration_rows, [39 * mm, 133 * mm]))
    S += [Spacer(1, 5 * mm), P("Data protection boundary", "H2x"), P("Agent serializers allow only approved client, property, transaction, order-status, document, message, and referral fields. Vendor cost, markup, fees, profit, margin, payment data, internal notes, private contacts, tokens, and audit metadata are excluded. Embedded contact details in messages and file names are redacted where required."), PageBreak()]

    # Residential overview
    S += section_header("06", "Residential Client Portal", "The Residential Client Portal gives homeowners a polished self-service experience from property setup and service request through estimate approval, scheduling, completion, invoicing, and historical records.")
    residential_nav = [
        ("Home dashboard", "Priority actions, service progress, next appointment, Autopilot score, estimates, readiness, maintenance, active jobs, recent activity, latest completion, and Book Again."),
        ("Properties", "Property switcher, details, service history, home systems, warranties, access notes, Property Passport, and utility records."),
        ("Jobs and estimates", "Active and historical work, status tracker, estimates requiring action, completion notes, and before/after evidence."),
        ("Invoices and billing", "Invoice detail, downloadable PDFs and receipts, hosted checkout, payment confirmation, saved payment method summary, and provider-hosted billing management."),
        ("Request service", "Standard and emergency paths, property/service selection, issue details, urgency, preferred timing, access instructions, and uploads."),
        ("Autopilot and maintenance", "Service toggles, maintenance schedule, request-now/skip controls, seasonal recommendations, and explicit-consent approval thresholds."),
        ("Messages, notifications, account", "Order-scoped communication, activity, preferences, profile, referral history, and account administration."),
    ]
    S.append(data_table(["AREA", "IMPLEMENTED EXPERIENCE"], residential_nav, [40 * mm, 132 * mm]))
    S += [Spacer(1, 6 * mm), info_box("Client experience outcome", "Homeowners can understand what is happening, what requires their decision, what is scheduled next, what has been completed, and what has been billed - without needing internal CRM access or repeated support contact.", "green"), PageBreak()]

    # Residential dashboard
    S += section_header("06.1", "Residential dashboard and active service tracking", "The home view aggregates the most important property and service information into an action-oriented homeowner experience.")
    S.append(two_col([
        P("Dashboard hierarchy", "H2x"),
        bullet("Property-aware greeting and property selection."),
        bullet("Prioritized next steps across estimates, schedules, billing, and property readiness."),
        bullet("Latest service progress with lifecycle status."),
        bullet("Next appointment with timing and context."),
        bullet("Estimates to review and active jobs."),
        bullet("Autopilot score and upcoming maintenance."),
        bullet("Recent activity, latest completed service, and Book Again."),
    ], [
        card("Status clarity", "Jobs are presented using a client-friendly lifecycle: request received, estimate, approved, scheduled, work activity, completed, invoiced, and paid when the underlying record supports the state.", BLUE),
        Spacer(1, 4*mm),
        card("Action before information", "The dashboard elevates the homeowner's required decisions - especially estimate review, upcoming visits, billing, and incomplete property details.", ACCENT),
        Spacer(1, 4*mm),
        card("Evidence at completion", "Authorized service notes and before/after photos are attached to job history, providing a durable record of what was performed.", GREEN),
    ]))
    S += [Spacer(1, 7 * mm)]
    S.append(FlowDiagram(["Request received", "Estimate ready", "Client approval", "Scheduled visit", "Work completed", "Invoice and payment"], [INK, ACCENT, BLUE, CHARCOAL, GREEN, SLATE], font_size=6.2))
    S += [PageBreak()]

    # Estimate/payment
    S += section_header("06.2", "Estimates, invoices, and payment management", "Transactional workflows are designed to keep financial authority with the homeowner and keep sensitive payment data outside the application server.")
    rows = [
        ("Pending estimates", "Lists property-scoped estimates requiring review. Detail view includes customer-facing scope and pricing, supporting PDF download."),
        ("Decision workflow", "An authorized user with estimate permission can approve or request changes. Decisions are rate-limited, validated, recorded, and reflected in the workflow state."),
        ("Invoice history", "Property-scoped invoice list and detail views show issued records and payment status. Authorized PDFs can be downloaded through scoped routes."),
        ("Receipts", "Paid records can expose an authorized downloadable receipt PDF linked to the payment record."),
        ("Hosted checkout", "Invoice checkout is initiated through a server-created hosted session, limiting exposure of payment credentials."),
        ("Saved payment methods", "Billing summary is displayed in the portal; setup and payment-method management are completed through provider-hosted sessions so raw card data does not touch SMPLfix servers."),
        ("Payment confirmation", "Confirmed provider results update shared invoice/payment state and invalidate affected dashboard aggregates."),
    ]
    S.append(data_table(["CAPABILITY", "HOW IT WORKS"], rows, [42 * mm, 130 * mm]))
    S += [Spacer(1, 6 * mm), info_box("Financial privacy", "Customer and agent APIs do not expose vendor cost, markup, coordination fees, processing costs, profit, margin, internal notes, tokens, or payment credentials. Billing permissions are membership-controlled and enforced server-side.", "red"), PageBreak()]

    # Properties and history
    S += section_header("06.3", "Property management, job history, and home records", "A first-class Property model keeps every job, document, membership, schedule, and financial record attached to the correct location.")
    property_rows = [
        ("Multiple properties", "Users can switch among authorized properties; list and detail endpoints are membership-scoped. Add-property uses validated address identity and transactional creation."),
        ("Property details", "Homeowner-editable location information is separated from protected system fields and is controlled by manage-property permission."),
        ("Job history", "Completed and current Orders are shown by property, including client-safe service notes, schedule context, status, and eligible repeat-service actions."),
        ("Completion photos", "Before and after evidence is streamed only through an authorized order/property route with private cache controls."),
        ("Property Passport", "Structured entries and uploaded documents create a durable home record with authenticated retrieval."),
        ("Home systems and warranties", "Home equipment, warranties, and access instructions can be maintained for better service readiness."),
        ("Utilities", "Electricity, water, and gas readings can be recorded with period, usage, unit, amount, and notes."),
        ("Autopilot and maintenance", "Per-property preventive services, due dates, request-now and skip actions, seasonal recommendations, and explicit-consent controls support proactive care."),
    ]
    S.append(data_table(["FEATURE", "IMPLEMENTED OPERATION"], property_rows, [43 * mm, 129 * mm]))
    S += [Spacer(1, 5 * mm), P("Book Again", "H2x"), P("A completed service can seed a new request without copying stale price, schedule, or vendor assignment. The new record re-enters the normal review workflow, preserving current pricing and operational control."), PageBreak()]

    # Residential request journey
    S += section_header("06.4", "Complete residential user journey", "The residential journey is connected end-to-end, with staff controls at operational stages and client authority at customer decision stages.")
    journey = [
        ("1. Access", "Secure sign-in routes the homeowner to the residential experience. Membership determines visible properties and allowed actions."),
        ("2. Select property", "The portal establishes the active property context for jobs, estimates, invoices, files, maintenance, and new requests."),
        ("3. Request service", "The homeowner submits a standard or emergency request with service, issue description, urgency, timing, access notes, and files. Duplicate submission protection and upload limits are applied."),
        ("4. CRM review", "The shared Order enters Service Requests for coordinator review and vendor distribution. No parallel portal-only work record is created."),
        ("5. Estimate", "Internal staff prepare a customer estimate. The homeowner reviews, downloads, approves, or requests changes."),
        ("6. Schedule and service", "Approved work is scheduled. The portal shows visit status; internal staff and vendors execute the operational workflow."),
        ("7. Completion", "Service notes and completion evidence are recorded. The homeowner sees completed history and can use Book Again."),
        ("8. Invoice and payment", "The invoice is released to the portal, payment is completed through the hosted flow, and invoice/receipt history remains available."),
    ]
    S.append(data_table(["STEP", "USER AND SYSTEM OPERATION"], journey, [35 * mm, 137 * mm]))
    S += [Spacer(1, 6 * mm)]
    S.append(FlowDiagram(["Homeowner", "Residential API", "Canonical Order", "Service Requests", "Completion + Billing", "Portal history"], [BLUE, ACCENT, INK, CHARCOAL, GREEN, BLUE], font_size=6.2))
    S += [PageBreak()]

    # Residential integration
    S += section_header("06.5", "Residential Portal integration with CRM", "The portal is a secure action and visibility layer over the CRM's shared records, not a separate customer-service application.")
    integration = [
        ("Property membership", "All property, order, invoice, document, and feature queries are joined back to an active membership for the signed-in user."),
        ("Service requests", "Create shared Orders with property/customer context and source metadata; synchronize them into the workflow and internal request workspace."),
        ("Estimates and schedules", "Read from the same quote and scheduling records used by internal operations. Customer decisions advance the canonical workflow."),
        ("Completion and invoices", "JobCompletion, CustomerInvoice, Payment, and document records become visible through safe, scoped portal endpoints."),
        ("Activity and notifications", "PortalActivity and Notification records communicate relevant changes; messages are order-scoped and contact-redacted."),
        ("Live updates", "Event endpoints support timely portal refresh while standard endpoints remain authoritative for current state."),
        ("Cache coherence", "Mutations affecting dashboard totals invalidate server-side aggregate cache entries so internal metrics refresh safely."),
    ]
    S.append(data_table(["INTEGRATION POINT", "IMPLEMENTATION"], integration, [43 * mm, 129 * mm]))
    S += [Spacer(1, 7 * mm), info_box("Isolation guarantee", "Changing a property, order, invoice, message, or document identifier does not expand access. Scoped lookups return no record when the authenticated membership does not authorize it, reducing cross-account disclosure risk.", "green"), PageBreak()]

    # Performance
    S += section_header("07", "Software Performance Optimization", "Completed milestone: the dashboard data path was redesigned to replace large collection downloads and client-side aggregation with a purpose-built aggregate endpoint and coordinated cache strategy.")
    S.append(Table([[StatusPill("COMPLETED MILESTONE")]], colWidths=[172*mm], style=TableStyle([("ALIGN",(0,0),(-1,-1),"RIGHT")])) )
    S += [Spacer(1, 4 * mm)]
    before_after = [
        ("Initial requests", "Multiple stats, vendor, employee, payment, order, customer, and payment collection requests", "One primary GET /api/dashboard/stats request"),
        ("Order volume", "Overview loaded up to thousands of records into the browser", "MongoDB aggregation and limited recent records return only dashboard data"),
        ("Computation", "Browser reduced large arrays for KPIs, leaderboards, financials, workflow counts, and customers", "Server calculates grouped and summarized results"),
        ("Payload", "Large collection JSON transferred on initial load", "Compact purpose-specific response"),
        ("Caching", "Repeated overview reads could repeat expensive work", "Default 60-second server cache with force-refresh support"),
        ("Coherence", "Independent views could refresh at different times", "Mutations invalidate dashboard stats cache across orders, customers, vendors, employees, payments, pipeline, stages, scheduling, and closeout"),
    ]
    S.append(data_table(["AREA", "BEFORE", "COMPLETED DESIGN"], before_after, [34 * mm, 65 * mm, 73 * mm]))
    S += [Spacer(1, 6 * mm), P("Measured baseline captured during optimization", "H2x"), P("The performance audit recorded representative large-list response times of approximately 2.25 seconds for orders, 1.29 seconds for customers, and 1.52 seconds for payments before those calls were removed from the dashboard boot path. The milestone changes the architecture of the request path; production monitoring remains the source of truth for environment-specific latency."), PageBreak()]

    # Performance technical
    S += section_header("07.1", "Technical optimization work and impact", "The optimization addresses loading speed, database efficiency, backend latency, frontend work, scalability, and reliability as one coordinated performance objective.")
    perf_rows = [
        ("Application loading speed", "The overview starts with one aggregate request rather than several large list calls. Fewer round trips and a smaller response reduce time to first meaningful dashboard content."),
        ("Database query performance", "MongoDB aggregate pipelines, countDocuments, constrained recent-record queries, and compound indexes execute summaries close to the data and avoid full client-side scans."),
        ("Backend response times", "A default 60-second in-memory cache serves repeated dashboard views quickly. Cache keys include top-customer date filters; a refresh flag bypasses cached results when requested."),
        ("Frontend performance", "Reduced JSON parsing, memory allocation, array filtering, and rerendering lower main-thread work. The browser receives display-ready metrics, timelines, leaderboards, and summaries."),
        ("Overall efficiency", "One coherent payload supplies KPIs, workflow counts, vendor categories, employees, recent activity, revenue timeline, financial summary, and top customers."),
        ("Scalability", "Work grows with database aggregation and indexed query execution rather than transferring entire operational collections. The design specifically targets data sets above 10,000 records."),
        ("Reliability", "Mutation-aware invalidation limits stale operational metrics. A legacy fallback exists only for compatibility if the aggregate endpoint is unavailable, preserving functional continuity."),
    ]
    S.append(data_table(["IMPACT AREA", "COMPLETED IMPROVEMENT"], perf_rows, [43 * mm, 129 * mm]))
    S += [Spacer(1, 6 * mm)]
    S.append(FlowDiagram(["Dashboard opens", "Aggregate query", "Cache response", "Compact JSON", "Fast render"], [INK, ACCENT, GREEN, BLUE, CHARCOAL]))
    S += [Spacer(1, 4 * mm), info_box("Operational expectation", "Expected results are fewer network requests, reduced database read volume, smaller payloads, lower browser memory pressure, fewer overview rerenders, and more predictable scaling. Environment-specific SLAs should be maintained through production telemetry and load testing.", "blue"), PageBreak()]

    # Workflow redesign
    S += section_header("08", "Workflow Center Redesign", "Completed milestone: the Workflow Center has been rebuilt as a focused operational command surface for request intake, vendor quotes, customer approval, scheduling, and closeout.")
    S.append(Table([[StatusPill("COMPLETED MILESTONE")]], colWidths=[172*mm], style=TableStyle([("ALIGN",(0,0),(-1,-1),"RIGHT")])) )
    S += [Spacer(1, 4 * mm)]
    redesign_rows = [
        ("Information hierarchy", "Stage tools and legacy views were harder to scan as one operational journey", "Unified overview with KPI row, Needs Attention queue, recent activity, consistent stage navigation, and direct next actions"),
        ("Navigation", "Operators navigated separate functional areas with less shared context", "Six explicit stages with preserved route state, workspace context, back/forward behavior, and separate Service Requests workspace"),
        ("Filtering", "Limited or inconsistent stage filtering", "Shared labeled toolbar for attention, issue type, state, and updated-since date with persisted UI state"),
        ("Workspaces", "Forms and supporting context competed for space", "Stage-specific panels, tabs, comparison views, readiness sidebars, timelines, sticky actions, and live totals"),
        ("Responsiveness", "Dense operational controls risked overflow on smaller screens", "Desktop, tablet, and mobile containment, wrapping actions, responsive card layouts, and touch-friendly controls"),
        ("Accessibility", "Interaction patterns were not consistently exposed", "Semantic tabs/search/dialogs, focus-visible states, keyboard activation, reduced-motion support, and live regions"),
        ("Visual system", "Legacy blue-dominant workflow styling was inconsistent with the main brand", "Monochrome SMPLfix visual language, consistent surfaces, spacing, status badges, and icon treatment"),
    ]
    S.append(data_table(["AREA", "PREVIOUS LIMITATION", "REDESIGNED DELIVERY"], redesign_rows, [31 * mm, 63 * mm, 78 * mm]))
    S += [PageBreak()]

    # Workflow overview
    S += section_header("08.1", "Redesigned overview, layout, and navigation", "The overview shows current performance and exceptions before staff enter an individual stage, reducing time spent searching for the next important task.")
    S.append(two_col([
        P("Overview components", "H2x"),
        bullet("Five operational KPI cards: Open Requests, Waiting for Vendors, Awaiting Approval, Scheduled This Week, and Ready to Close."),
        bullet("Needs Attention queue for blocked, overdue, or waiting items."),
        bullet("Attention category tabs with current counts."),
        bullet("Recent Activity list with relative time."),
        bullet("Refresh control and visible last-updated state."),
        bullet("Skeleton, empty, and all-clear states."),
    ], [
        P("Stage workspace improvements", "H2x"),
        bullet("Consistent summary, filters, record lists, workspaces, and action placement."),
        bullet("Context stays attached to the selected Order and its journey."),
        bullet("Incoming quote tabs separate sourcing, comparison, and communication."),
        bullet("Outgoing estimate readiness panel supports accurate release."),
        bullet("Scheduling presents confirmed detail and Arizona time context."),
        bullet("Closeout groups completion evidence, invoice, satisfaction, and payment proof activity."),
    ]))
    S += [Spacer(1, 7 * mm)]
    S.append(FlowDiagram(["Overview KPIs", "Attention queue", "Open stage", "Complete next action", "State + pipeline sync"], [INK, RED, ACCENT, BLUE, GREEN]))
    S += [Spacer(1, 4 * mm), info_box("Productivity result", "The redesign turns workflow management from navigation between disconnected tools into one guided operational sequence. Staff can identify exceptions, open the right record, understand its history, and perform the next action with less context switching.", "green"), PageBreak()]

    # Six stages
    S += section_header("08.2", "Six-stage workflow organization", "Every stage uses the canonical Order and contributes to a continuous service journey. Pipeline records remain synchronized for broader CRM visibility.")
    stage_rows = [
        ("1. Request intake", "Review request, customer, property, scope, readiness, required fields, and intake health before sourcing."),
        ("2. Incoming quotes", "Start sourcing, select eligible vendors, distribute leads, review compliance, compare bids, request revisions, and select an incoming quote."),
        ("3. Customer estimate", "Build the customer-facing estimate, confirm readiness, generate/send PDF, monitor delivery, revise, resend, or void."),
        ("4. Customer approval", "Track client decision, change requests, audit timeline, and readiness for scheduling."),
        ("5. Scheduling", "Propose service timing, capture vendor/customer decisions, confirm visit information, generate work order PDF, and manage delivery failures."),
        ("6. Completion and closeout", "Collect before/after evidence and service notes, complete the job, generate invoice/payment records, manage customer satisfaction, verify payment proof, and resolve exceptions."),
    ]
    S.append(data_table(["STAGE", "OPERATIONAL RESPONSIBILITY"], stage_rows, [43 * mm, 129 * mm]))
    S += [Spacer(1, 6 * mm), P("Workflow and Pipeline synchronization", "H2x"), P("Workflow state maps to a broad Order status and a stable Pipeline stage. Automated transitions create or update the linked PipelineRecord, while manual dragging is blocked for workflow-managed Orders. This prevents the visual pipeline from contradicting the operational workflow."),
          Spacer(1, 3 * mm)]
    S.append(FlowDiagram(["Request received", "Vendor sourcing", "Estimate sent", "Approved", "Scheduled", "Closeout / paid"], [INK, ACCENT, BLUE, GREEN, CHARCOAL, SLATE], font_size=6.5))
    S += [PageBreak()]

    # Service requests and workflow center split
    S += section_header("08.3", "Operational separation without data duplication", "Portal-originated requests and internal/legacy workflow work use distinct workspaces while continuing to operate on the same canonical records and stage services.")
    split_rows = [
        ("Service Requests workspace", "Residential, agent-fulfillment, and commercial portal sources", "Full six-stage lifecycle for review, vendor bidding, estimate, approval, scheduling, completion, invoice, and payment closeout."),
        ("Workflow Center", "Website and internal/legacy operational sources, excluding portal workspace sources", "Same stage framework for internal work, with overview metrics and attention queues scoped to the appropriate source set."),
        ("Shared services", "Both workspaces", "Order, quotes, scheduling, approvals, closeout, invoice/payment history, journey, Pipeline synchronization, and document/evidence records."),
    ]
    S.append(data_table(["WORKSPACE", "SCOPE", "OPERATION"], split_rows, [40 * mm, 55 * mm, 77 * mm]))
    S += [Spacer(1, 7 * mm), P("Why this matters", "H2x"), P("Operational teams gain a cleaner queue without creating a second service process. Source-based server filtering organizes work; it does not change authorization and does not copy Orders. Refresh, history navigation, late responses, notifications, invoices, and portal visibility continue to resolve against the original record."),
          Spacer(1, 4 * mm), info_box("Completed redesign outcome", "Internal teams now have a consistent, responsive, accessible, and brand-aligned workflow system with clearer exceptions, safer state transitions, and less operational ambiguity.", "gold"), PageBreak()]

    # Quality
    S += section_header("09", "Quality, security, and reliability", "The portals and workflow system include explicit safeguards for isolation, privacy, file access, state transitions, and operational continuity.")
    quality_rows = [
        ("Authentication and routing", "Server-authenticated identity determines the portal; role selection is not trusted from a URL or client dropdown."),
        ("Record-level authorization", "Membership, ownership, transaction status, permission flags, and access expiry scope every protected lookup."),
        ("Fail-closed serialization", "External responses use allowlists and private-field guards. Internal economics and audit-only data do not rely on CSS hiding."),
        ("Secure files", "Uploads are size/type checked; protected downloads re-check access and use private, no-store caching. GridFS supports persisted evidence and documents."),
        ("Token handling", "Invitation and public workflow tokens are stored as hashes, expire, and use single-use or rotation/revocation patterns as applicable."),
        ("Auditability", "PortalActivity, SecurityAuditEvent, history arrays, workflow journeys, message read state, and outbox status support traceability."),
        ("State integrity", "Workflow transition rules and Pipeline synchronization prevent contradictory movement and preserve one lifecycle."),
        ("Responsive and accessible UX", "Keyboard interaction, focus visibility, semantic dialogs/tabs, live states, reduced-motion support, responsive breakpoints, and empty/error/loading states are represented in the implementation and tests."),
        ("Backup and recovery", "Agent portal backup, restore, verification, and release/runbook assets support operational recovery procedures."),
    ]
    S.append(data_table(["CONTROL", "IMPLEMENTED SAFEGUARD"], quality_rows, [42 * mm, 130 * mm]))
    S += [Spacer(1, 6 * mm), P("Verification footprint", "H2x"), P("The repository includes focused automated coverage for agent portal security and integrations, residential account and transactional workflows, service request workspace isolation, workflow/pipeline synchronization, responsive workflow UI, authentication, order/vendor assignments, and portal account administration. Release checklists add deployment, accessibility, privacy, and rollback gates."), PageBreak()]

    # Completed matrix
    S += section_header("10", "Final project overview", "The completed work creates a coherent platform foundation that improves client experience, operational control, performance, and future scalability.")
    matrix = [
        ("Agent self-service", "Delivered", "Faster transaction coordination, controlled client access, closing readiness, secure records, and reduced manual status follow-up."),
        ("Homeowner self-service", "Delivered", "Clear service lifecycle, direct estimate decisions, online billing, durable home records, and easier repeat service."),
        ("CRM integration", "Delivered", "One canonical lifecycle, less duplicate entry, consistent history, and immediate internal visibility."),
        ("Performance", "Completed milestone", "Smaller boot payload, fewer requests, lower browser work, cached aggregates, indexed queries, and improved scaling posture."),
        ("Workflow operations", "Completed milestone", "Clearer priorities, fewer context switches, consistent stages, safer transitions, and better exception management."),
        ("Security and governance", "Delivered", "Role and relationship scoping, client-safe data contracts, controlled files, hashed tokens, and audit records."),
    ]
    S.append(data_table(["OUTCOME", "STATUS", "BUSINESS IMPACT"], matrix, [39 * mm, 34 * mm, 99 * mm]))
    S += [Spacer(1, 8 * mm)]
    S.append(info_box("Overall conclusion", "The software now supports the full path from external request to internal fulfillment and back to client-visible completion. The agent and residential experiences are differentiated by role, yet both remain anchored to the same CRM, Workflow Center, backend rules, database records, documents, and audit history.", "green"))
    S += [Spacer(1, 7 * mm), P("Ongoing improvement program", "H2x"), P("With the core deliverables complete, ongoing work should focus on operational excellence rather than foundational feature completion: production performance telemetry, capacity/load testing, conversion and cycle-time analytics, notification deliverability, accessibility regression checks, database index observation, backup/restore exercises, and iterative UX refinement based on real user behavior."),
          Spacer(1, 4 * mm)]
    S.append(two_col([
        card("Client value", "A professional, transparent service experience that builds confidence and reduces friction from request to receipt.", ACCENT),
    ], [
        card("Company value", "A scalable operating model with shared records, measurable workflows, clearer accountability, and lower coordination overhead.", GREEN),
    ]))
    S += [PageBreak()]

    # Appendix
    S += section_header("APPENDIX A", "Key records and integration responsibilities", "The following domain records form the shared contract between portal experiences and internal operations.")
    records = [
        ("User", "Authenticated identity and role"),
        ("Customer", "Client account and legacy CRM relationship"),
        ("Property", "Canonical service location"),
        ("PropertyMembership", "User-to-property permissions and lifecycle"),
        ("RealEstateTransaction", "Agent/client/property scope, close date, access window, readiness"),
        ("Order", "Canonical service request and workflow anchor"),
        ("IncomingQuote / OutgoingQuote", "Vendor bid and customer estimate lifecycle"),
        ("JobSchedule / JobCompletion", "Visit decisions, work order, evidence, completion notes"),
        ("CustomerInvoice / Payment", "Customer billing and payment state"),
        ("PortalActivity / Notification", "User-facing timeline and actionable alerts"),
        ("ResidentialMessage", "Order-scoped, role-labeled communication"),
        ("PipelineRecord / Movement", "CRM pipeline representation synchronized from workflow"),
        ("PortalSyncEvent", "Cross-portal/CRM event delivery and traceability"),
    ]
    S.append(data_table(["RECORD", "RESPONSIBILITY"], records, [55 * mm, 117 * mm]))
    S += [Spacer(1, 7 * mm), P("Technical stack", "H2x"), P("Node.js and Express application services; MongoDB with Mongoose models and indexes; GridFS-backed controlled file storage; server-rendered/static HTML, CSS, and JavaScript portal clients; PDF generation for estimates, invoices, receipts, work orders, and transaction packages; in-memory aggregate caching; event, notification, activity, and outbox records for operational communication."), PageBreak()]

    S += section_header("APPENDIX B", "Operational workflow reference", "A concise view of the lifecycle shared across portal-originated and internal service work.")
    ref_rows = [
        ("Request received", "Order created with source, customer, property, service, urgency, and portal/transaction context", "Internal review"),
        ("Vendor sourcing", "Eligible vendors, lead distribution, compliance review, quotes, comparison, and selection", "Selected vendor cost basis"),
        ("Customer estimate", "Client-safe estimate prepared, PDF generated, delivery tracked", "Client decision"),
        ("Approval", "Approve or request changes; audit and workflow state updated", "Scheduling readiness"),
        ("Scheduling", "Proposals, confirmed window, work order, vendor/customer communication", "Service execution"),
        ("Closeout", "Completion evidence, service notes, invoice/payment records, satisfaction, proof handling", "Completed/paid history"),
    ]
    S.append(data_table(["STATE", "PRIMARY SYSTEM ACTIVITY", "OUTPUT"], ref_rows, [34 * mm, 98 * mm, 40 * mm]))
    S += [Spacer(1, 8 * mm)]
    S.append(FlowDiagram(["Request", "Source", "Estimate", "Approve", "Schedule", "Complete", "Invoice", "Paid"], [INK, ACCENT, BLUE, GREEN, CHARCOAL, ACCENT, SLATE, GREEN], height=31*mm, font_size=5.8))
    S += [Spacer(1, 8 * mm), info_box("Report end", "This document records the completed solution state and its business value as of 30 November 2026. It is intended to support stakeholder review, client presentation, operational handover, and future roadmap planning.", "gold")]
    return S


def build_client_story():
    """Six-page client-facing completion summary."""
    S = []

    # Page 1 - Cover
    S += [Spacer(1, 34 * mm)]
    if LOGO_REVERSED.exists():
        S.append(Image(str(LOGO_REVERSED), width=52 * mm, height=15 * mm, hAlign="LEFT"))
    S += [
        Spacer(1, 24 * mm),
        Table([[P("CLIENT COMPLETION SUMMARY", "SectionKicker")]], colWidths=[170 * mm],
              style=TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 19 * mm)])),
        Table([[P("Software Development<br/>Progress & Completed Work Report", "ReportTitle")]],
              colWidths=[170 * mm], style=TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 19 * mm)])),
        Table([[P("A clear overview of the completed client portals, operational improvements, and system integration delivered for SMPLfix.", "CoverSubtitle")]],
              colWidths=[151 * mm], style=TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 19 * mm)])),
        Spacer(1, 34 * mm),
        Table([[P("REPORTING DATE", "SectionKicker"), P("DELIVERY STATUS", "SectionKicker")],
               [P("30 November 2026", "CoverSubtitle"), P("COMPLETED DELIVERABLES", "CoverSubtitle")]],
              colWidths=[70 * mm, 90 * mm], style=TableStyle([
                  ("LEFTPADDING", (0, 0), (-1, -1), 19 * mm),
                  ("TOPPADDING", (0, 0), (-1, -1), 2),
              ])),
        Spacer(1, 30 * mm),
        Table([[P("PREPARED FOR", "SectionKicker")], [P("Client and Company Stakeholders", "CoverSubtitle")]],
              colWidths=[170 * mm], style=TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 19 * mm)])),
        NextPageTemplate("Normal"), PageBreak(),
    ]

    # Page 2 - What we completed
    S += section_header("01", "What we completed", "The completed work gives real estate agents and residential clients dedicated, easy-to-use portals while keeping every request, job, document, invoice, and status connected to the internal SMPLfix system.")
    S.append(info_box("Project result", "Two complete client-facing experiences now work with the same CRM and service workflow. Agents can coordinate property work and closing activity, while homeowners can manage services, approvals, schedules, invoices, payments, and property records.", "green"))
    S += [Spacer(1, 6 * mm)]
    overview = [
        ("Real Estate Agent Portal", "A transaction-focused workspace for managing clients, properties, closing deadlines, service requests, documents, messages, and progress."),
        ("Residential Client Portal", "A homeowner dashboard for requesting service, reviewing estimates, tracking active jobs, managing invoices and payment methods, and viewing completed work."),
        ("Workflow Center Redesign", "A clearer internal process for moving work from request intake through vendor quotes, customer approval, scheduling, completion, invoicing, and payment."),
        ("Performance Optimization", "A faster dashboard data flow using database summaries, caching, smaller responses, and reduced browser processing."),
        ("System Integration", "Portal activity automatically connects to shared CRM records so internal staff and clients work from the same information."),
    ]
    S.append(data_table(["COMPLETED AREA", "CLIENT-FRIENDLY SUMMARY"], overview, [48 * mm, 124 * mm]))
    S += [Spacer(1, 7 * mm), P("How the complete system works", "H2x")]
    S.append(FlowDiagram(["Client or agent action", "Portal", "Internal CRM", "Service workflow", "Status returned to portal"],
                         [BLUE, ACCENT, INK, CHARCOAL, GREEN], height=34 * mm, font_size=6.7))
    S += [Spacer(1, 4 * mm), P("The portals do not create separate copies of customer work. A request submitted online becomes the same job used by the internal team, keeping progress, documents, estimates, schedules, invoices, and history consistent for everyone."), PageBreak()]

    # Page 3 - Agent portal
    S += section_header("02", "Real Estate Agent Portal", "The Agent Portal helps real estate professionals coordinate property services and closing-related work without giving them access to private homeowner billing or internal company financial information.")
    agent_rows = [
        ("Dashboard", "Shows priority actions, upcoming appointments, closing deadlines, active transactions, open service work, referrals, and recent activity."),
        ("Clients and properties", "Agents invite homeowners, view authorized clients and properties, and manage pending, accepted, expired, or revoked invitations."),
        ("Transaction workspace", "Each transaction brings together the close date, property, readiness checklist, repair items, risks, appointments, jobs, and documents."),
        ("Service requests", "Agents can request work for an authorized property, add scope and timing details, upload supporting files, and follow job progress."),
        ("Documents", "Inspection reports, property files, estimates, invoices, and completion records are organized by transaction and can be prepared as a client-safe package."),
        ("Communication", "Order messages are logged inside SMPLfix. Direct contact details are protected and important updates appear through notifications."),
        ("Access control", "Access is property-specific and connected to an active transaction. It can expire, be extended by staff, or be revoked."),
    ]
    S.append(data_table(["FEATURE", "HOW IT WORKS"], agent_rows, [42 * mm, 130 * mm]))
    S += [Spacer(1, 6 * mm), P("Typical agent journey", "H2x")]
    S.append(FlowDiagram(["Invite homeowner", "Open transaction", "Request service", "Track work", "Prepare closing records"],
                         [INK, ACCENT, BLUE, CHARCOAL, GREEN], height=32 * mm, font_size=6.8))
    S += [Spacer(1, 3 * mm), info_box("Clear permission boundary", "Agents can coordinate work and view authorized progress. Estimate approval, payment methods, invoice payment, and property ownership remain under homeowner control.", "blue"), PageBreak()]

    # Page 4 - Residential portal
    S += section_header("03", "Residential Client Portal", "The Residential Portal gives homeowners one simple place to manage their properties and follow the complete service journey from request to payment and job history.")
    residential_rows = [
        ("Home dashboard", "Highlights estimates needing action, active jobs, service progress, the next appointment, maintenance items, and recent activity."),
        ("Request service", "Homeowners select a property and service, explain the issue, choose urgency and preferred timing, add access notes, and upload photos or documents."),
        ("Estimates", "Pending estimates are shown clearly. Authorized homeowners can review the details, download the estimate, approve it, or request changes."),
        ("Active jobs", "Jobs show an easy-to-follow status from request received through approval, scheduling, completion, invoice, and payment."),
        ("Invoices and payments", "Clients can view invoice history, download invoices and receipts, pay through a hosted checkout, and manage saved payment methods securely."),
        ("Job history", "Completed work remains available with service notes, before-and-after photos, documents, and a Book Again option."),
        ("Property management", "Clients can manage multiple properties, property details, home systems, warranties, access information, utility records, and Property Passport documents."),
        ("Maintenance features", "Autopilot settings, upcoming maintenance, seasonal recommendations, and request-now or skip actions support preventive home care."),
    ]
    S.append(data_table(["FEATURE", "HOW IT WORKS"], residential_rows, [42 * mm, 130 * mm]))
    S += [Spacer(1, 6 * mm), P("Typical homeowner journey", "H2x")]
    S.append(FlowDiagram(["Request service", "Review estimate", "Approve work", "Track appointment", "View completion", "Pay invoice"],
                         [INK, ACCENT, BLUE, CHARCOAL, GREEN, SLATE], height=31 * mm, font_size=6.2))
    S += [Spacer(1, 3 * mm), info_box("Connected to the internal team", "Every request enters the internal Service Requests workflow. Staff review the request, coordinate vendors, prepare the estimate, schedule the work, record completion, and release the invoice back to the same client portal.", "green"), PageBreak()]

    # Page 5 - Other completed work
    S += section_header("04", "Other completed work", "Two major supporting milestones improve the speed of the software and the way the internal team manages service operations.")
    S.append(Table([[StatusPill("COMPLETED")]], colWidths=[172 * mm], style=TableStyle([("ALIGN", (0, 0), (-1, -1), "RIGHT")])))
    S += [P("Software Performance Optimization", "H2x")]
    perf_rows = [
        ("Faster loading", "The dashboard now uses one main summary request instead of loading several large data lists when the overview opens."),
        ("Better database performance", "MongoDB aggregation, counts, limited recent records, and targeted indexes return only the information required."),
        ("Faster repeat views", "Dashboard summaries are cached for 60 seconds by default and refreshed when important data changes."),
        ("Less browser work", "Smaller responses reduce network transfer, memory use, data processing, and repeated rendering."),
        ("Improved scalability", "The optimized approach is designed to remain efficient as orders, customers, payments, and activity records grow."),
    ]
    S.append(data_table(["IMPROVEMENT", "RESULT"], perf_rows, [43 * mm, 129 * mm]))
    S += [Spacer(1, 5 * mm), P("Workflow Center Redesign", "H2x")]
    workflow_rows = [
        ("New overview", "Operational KPI cards, a Needs Attention queue, recent activity, and direct next actions make priorities easier to see."),
        ("Six clear stages", "Request Intake, Vendor Quotes, Customer Estimate, Approval, Scheduling, and Completion/Closeout."),
        ("Improved navigation", "Consistent stage tabs, filters, status labels, workspaces, and back/forward behavior reduce confusion."),
        ("Better productivity", "Staff can find blocked or overdue work quickly and complete the next step with less context switching."),
        ("Responsive design", "The redesigned layouts support desktop, tablet, mobile, keyboard navigation, visible focus, and clear empty/error states."),
    ]
    S.append(data_table(["REDESIGNED AREA", "RESULT"], workflow_rows, [43 * mm, 129 * mm]))
    S += [PageBreak()]

    # Page 6 - Integration and value
    S += section_header("05", "System integration and project value", "All delivered modules work together as one connected platform, giving clients a simple experience while preserving full operational control for the internal team.")
    S.append(ArchitectureDiagram())
    S += [Spacer(1, 3 * mm)]
    value_rows = [
        ("One source of truth", "Customers, properties, jobs, estimates, schedules, invoices, payments, documents, and activity remain connected to shared records."),
        ("Less manual work", "Portal requests and decisions flow directly into the CRM, reducing duplicate entry and repeated status updates."),
        ("Better client experience", "Agents and homeowners receive clear dashboards, action items, progress tracking, documents, and history."),
        ("Stronger privacy", "Role and property access rules protect private homeowner information, internal pricing, payment details, and restricted files."),
        ("Improved operations", "The redesigned workflow gives staff a clear view of priorities, exceptions, and the next required action."),
        ("Ready to scale", "Optimized queries, compact responses, caching, indexes, and shared records support continued growth."),
    ]
    S.append(data_table(["BUSINESS VALUE", "DELIVERED IMPACT"], value_rows, [43 * mm, 129 * mm]))
    S += [Spacer(1, 6 * mm)]
    S.append(info_box("Final project overview", "The completed solution now supports the full journey from a client or agent request through internal review, vendor coordination, estimate approval, scheduling, completion, invoicing, payment, and long-term service history. The result is a cleaner client experience and a more efficient internal operation.", "gold"))
    return S


def main():
    OUT.parent.mkdir(parents=True, exist_ok=True)
    doc = ReportDocTemplate(
        str(OUT), pagesize=A4,
        leftMargin=19 * mm, rightMargin=19 * mm, topMargin=18 * mm, bottomMargin=18 * mm,
        title="Software Development Progress & Completed Work Report",
        author="Software Development & Delivery Team",
        subject="SMPLfix completed work, integrations, optimization, and workflow redesign",
        creator="SMPLfix Software Development & Delivery Team",
    )
    doc.build(build_client_story())
    print(OUT)


if __name__ == "__main__":
    main()
