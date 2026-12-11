# What we need from College IT

**This document can be forwarded as-is.**

We are adding attendance tracking that works while a student's phone screen is off. That is
only possible if the **Wi-Fi network** tells us which devices are connected, because no web
browser can report Wi-Fi status while a phone is asleep.

Nothing has been built against your network yet, and nothing will be until these questions are
answered — we do not want to guess at your equipment.

The application now has vendor-neutral signed observation ingestion, AP/zone mapping,
identity review, calibration tools, and a feature-flagged network attendance path. It is **not**
connected to campus infrastructure, and both presence flags remain disabled. The information
below is needed before a live controller adapter and on-campus agent can be implemented and
validated.

**Everything below is read-only.** We are not asking to change network configuration, other
than one optional timer setting noted in section 2.

---

## Section 1 — The question that decides everything

> ### How do students authenticate to the college Wi-Fi?
>
> **(a) Each student has their own Wi-Fi username and password** (WPA2/WPA3-Enterprise,
> 802.1X, often via RADIUS)
>
> **(b) There is one shared Wi-Fi password** that everyone uses (WPA2-Personal)
>
> **(c) Something else** — captive portal, certificates, MAC allowlist, open network

**If (a):** excellent. The network already knows every student by name, and we need nothing
installed on student phones. Go to section 2.

**If (b) or (c):** workable, but we can only see a hardware address, not a person. Students
will have to register their device once, and modern phones randomise these addresses, so it is
less reliable. Go to section 3.

---

## Section 2 — If students have individual Wi-Fi logins

This is the strong option. Your RADIUS server already produces an accounting record every time
a device joins, stays connected, and leaves.

**We need:**

- [ ] **RADIUS accounting access** — either permission to be added as an additional accounting
      target, or read access to the accounting log or database
- [ ] **The RADIUS shared secret** for that target (given to the on-campus agent only — it
      never leaves your network)
- [ ] **UDP port 1813** reachable from the agent host to the RADIUS server
- [ ] **Interim-update interval set to about 60 seconds.** This is usually 5–15 minutes by
      default. *This is the one configuration change we are asking for.* Without it, a
      student who leaves is still counted as present for up to fifteen minutes
- [ ] **Confirmation of what the RADIUS username looks like** — we need to match it to a
      student record. Is it the roll number, a college email, or something else? A single
      example (with a fictional student) is enough

---

## Section 3 — If the Wi-Fi uses a shared password

We will read the list of connected devices from your wireless controller.

**We need:**

- [ ] **Which controller you run**, and its version. For example: Cisco WLC, Cisco Catalyst
      Center, Cisco Meraki, Aruba Central, Aruba Instant, Ubiquiti UniFi, Ruckus, TP-Link
      Omada, MikroTik, or something else
- [ ] **A read-only API account or key.** Read-only is genuinely sufficient — we only ever
      list connected clients
- [ ] **The controller's URL or IP address** as reachable from inside the network
- [ ] **Confirmation of whether client MAC addresses are visible** in that API, or whether
      privacy settings mask them

---

## Section 4 — Needed either way

- [ ] **The exact SSID name(s)** that count as "college Wi-Fi". Case-sensitive. If there is a
      separate guest or staff network, please say which ones should **not** count
- [ ] **A small always-on host inside the network** to run a lightweight agent. A virtual
      machine, a Raspberry Pi, or space on an existing server is fine. It needs:
      - **outbound HTTPS only** — no inbound ports, no public exposure
      - roughly 256 MB RAM and negligible CPU
      - It exists so your controller never has to be reachable from the internet, and so the
        credentials above never leave your network
- [ ] **A list of access points and the room each one covers**, for the halls where guest
      lectures are held. Even a rough list is useful
- [ ] **Your data retention position.** Wi-Fi association records are personal data and reveal
      where a student was on campus and when. Please tell us how long you want that kept, and
      whether your privacy notice already covers it

---

## Section 5 — Two things worth knowing before you agree

**This changes what attendance proves.** The system will confirm that a *device* was connected
to an access point — not that the student was sitting in the room. A phone left in a bag in the
lecture hall would be counted as present.

We can narrow this by counting only the access points inside that specific hall, and by keeping
the face check at the start and end of a session. But it should be a decision the college makes
knowingly, not a surprise later.

**When the network goes quiet, we stop counting.** If the controller, the agent, or the link
between them fails, the system pauses attendance and flags it to the lecturer. It will not
assume students stayed. This means a network outage can cost students attendance time — we
think crediting time nobody verified would be worse, but you should know that is the trade
we have chosen.

---

## What happens once you reply

We build one adapter for your specific controller — the rest of the system is already written
and does not change. Typical effort is a few days, most of which is testing against your real
network rather than writing code.

If any of the above is difficult, tell us which part. There is usually more than one way to get
the same signal, and we would rather adjust than have you loosen something you would rather
not.
