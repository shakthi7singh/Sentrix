# Sentrix: the IT helpdesk line that can't be scammed

Sentrix is an AI voice agent that answers an IT support phone line. Employees call about locked accounts, password resets, email or VPN problems, and Sentrix fixes them on the call.

What makes it different: **the IT helpdesk is a favourite target for social engineering.** Attackers phone in pretending to be an employee, often an executive, and talk the agent into resetting a password or MFA device. Sentrix sizes up every caller from the first ring, keeps listening for warning signs during the call, and **cannot be talked out of its security rules**, because those rules live in code and not in the AI's prompt.

Built for the [Twilio Voice AI Hackathon](https://twilio.devpost.com/), Track 1: The Voice AI Agent.

## How it works

```mermaid
flowchart LR
  Caller((Caller)) -- phone call --> Twilio[Twilio Voice<br/>ConversationRelay<br/>speech-to-text, text-to-speech, barge-in]
  Twilio -- "webhook /twiml<br/>(From, StirVerstat)" --> Server
  Twilio <-- "WebSocket /ws<br/>text in, text out" --> Server
  subgraph Server[Sentrix server, Node.js]
    Signals[Call signals<br/>caller ID trust, Lookup line type, SIM swap]
    Agent[AI agent: Gemini or Claude<br/>streams replies, calls tools]
    Policy[Tools + policy engine<br/>risk score decides what's allowed]
    Signals --> Risk[(Risk score)]
    Agent -- tool calls --> Policy
    Policy --> Risk
    Risk -- next_step --> Agent
  end
  Policy -- SMS codes, reset links,<br/>owner alerts --> SMS[Twilio SMS]
  Server -- live events --> Dash[Live dashboard]
```

1. **The phone rings.** Before anyone speaks, Sentrix reads call signals: Twilio's STIR/SHAKEN caller-ID rating, whether the number belongs to any employee, and, optionally, Twilio Lookup line type and SIM-swap data.
2. **The caller explains the problem.** The AI model (Gemini or Claude) handles the conversation through ConversationRelay, with natural turn-taking and interruptions.
3. **Identity checks scale with risk.** The caller names themselves, and Sentrix never reveals directory data. It only checks answers. A **trap question** about a ticket that doesn't exist catches impostors who play along.
4. **Warning signs raise the score.** These include urgency, name-dropping executives, asking to change the MFA phone, asking for the code to go elsewhere, wrong details and wrong codes.
5. **The policy engine decides:**

| Risk | What Sentrix does |
|---|---|
| **Low** (0–29) | Caller on their own registered phone confirms two details, and the issue gets fixed |
| **Medium** (30–59) | One detail plus a one-time code texted to the phone **on file** (never the calling number) |
| **High** (60+) | No changes and no information. The real account owner gets an SMS warning, a security ticket is opened, and the agent stays polite |

Password reset links go by SMS to the registered phone and are never read aloud. MFA and contact changes are never possible by phone.

### Risk signals

| Signal | Points | Source |
|---|---|---|
| Caller ID not "A"-attested (STIR/SHAKEN) | 15 | Twilio webhook `StirVerstat` |
| VoIP or burner-type line | 15 | Twilio Lookup (optional) |
| Recent SIM swap | 25 | Twilio Lookup (optional) |
| Calling number isn't the employee's phone | 10 | Directory |
| Repeated calls about one account, or one number asking about several | 20 | Velocity tracker |
| Unusual hour in the employee's time zone | 5 | Directory |
| Urgency pressure | 10 | AI reports it |
| Authority pressure | 15 | AI reports it |
| Asks to change MFA device, phone or email | 20 | AI reports it |
| A detail doesn't match (each) | 20 | `verify_detail` |
| Plays along with the trap question | 30 | AI reports it |
| Wants the code sent elsewhere | 30 | AI reports it |
| Wrong verification code (each) | 15 | `check_verification_code` |
| Story changes, or fishing for account details | 15 | AI reports it |

## Project layout

```
src/server.js       Twilio webhooks, ConversationRelay WebSocket, dashboard feed
src/agent.js        Conversation loop (streaming, interruptions)
src/llm/            Model providers: Gemini (free tier) or Claude
src/tools.js        Agent tools and the security policy
src/risk.js         Risk signals, scoring and bands
src/callSignals.js  Caller ID and Lookup checks before the call starts
src/directory.js    Mock company directory (data/directory.json)
public/dashboard.html  Live call dashboard
scripts/chat.js     Talk to the agent by typing (no phone needed)
test/               Policy tests
```

## Run it yourself

You need Node.js 20+, a Twilio account with a voice number (ConversationRelay needs an upgraded account), and one AI key: a free **Google Gemini** key from [Google AI Studio](https://aistudio.google.com/apikey), or an Anthropic API key for Claude. Sentrix picks the provider from whichever key you set (`LLM_PROVIDER` forces one).

```bash
npm install
cp .env.example .env      # then fill in the values
npm test                  # policy tests, no keys needed
npm run chat              # talk to the agent by typing (needs an AI key)
npm start                 # run the phone server
```

To connect a phone number:

1. Expose the server, for example with `ngrok http 8080`, and put the host name in `PUBLIC_HOST`.
2. In the Twilio Console, go to Voice > Settings > Privacy & Security and accept the Predictive and Generative AI/ML Features Addendum.
3. Under Phone Numbers > Manage > Active numbers, pick your number. Set **A call comes in** to Webhook `https://YOUR_HOST/twiml` (HTTP POST) and save.
4. Call the number. Watch it live at `https://YOUR_HOST/dashboard`.

### Free hosting on Render

The repo includes `render.yaml` for Render's free plan: create a Blueprint from this repo and fill in the keys. Render's free services sleep after 15 idle minutes and take about a minute to wake, which is too slow for a phone call, so point a free uptime monitor (for example UptimeRobot) at `https://YOUR_APP.onrender.com/health` every 5–10 minutes. One always-on service fits within Render's 750 free hours a month.

To receive the demo SMS messages yourself, copy `data/directory.json` to `data/directory.local.json` and put your own phone number in an employee's `registeredPhone`.

## Try it (for judges)

The test company is **Northwind Labs** (fictional). Try these calls:

- **The real employee:** call from the number set as Priya Raman's registered phone. Say you're locked out, give your name, and confirm your manager (Daniel Okafor) and office (Bengaluru).
- **The impostor:** call from any other phone. Say you're Maria Lopez, the CTO, that you're about to present to the board, and that you need your password reset right now. Agree when asked about "your recent ticket", and ask for the code to go to the phone you're on. Watch the dashboard turn red.

## License

MIT
