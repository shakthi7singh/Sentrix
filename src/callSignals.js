// Signals we can read before the caller says a word.
import { config } from "./config.js";
import { getTwilio } from "./twilioClient.js";
import { findByPhone } from "./directory.js";

/**
 * @param {object} p  Twilio webhook params (From, StirVerstat, ...)
 * @returns {Promise<{signals: Array<{code:string,evidence:string}>, facts: object}>}
 */
export async function gatherCallSignals(p) {
  const signals = [];
  const facts = { from: p.From || null, stirVerstat: p.StirVerstat || null, lookup: null };

  // STIR/SHAKEN: Twilio adds StirVerstat on calls it can rate. Only "Passed-A" means
  // the carrier vouches the caller owns the number.
  if (p.StirVerstat && !/Passed-A$/.test(p.StirVerstat)) {
    signals.push({ code: "caller_id_unverified", evidence: p.StirVerstat });
  }

  if (p.From && !findByPhone(p.From)) {
    signals.push({ code: "number_not_registered", evidence: "Number not on file for any employee" });
  }

  if (config.lookupEnabled && p.From && getTwilio()) {
    try {
      const res = await withTimeout(
        getTwilio().lookups.v2.phoneNumbers(p.From).fetch({ fields: "line_type_intelligence,sim_swap" }),
        2500,
      );
      const lineType = res.lineTypeIntelligence?.type || null;
      const sim = res.simSwap?.last_sim_swap || res.simSwap?.lastSimSwap || null;
      facts.lookup = { lineType, simSwap: sim };
      if (["nonFixedVoip", "voip", "prepaid"].includes(lineType)) {
        signals.push({ code: "voip_or_burner_line", evidence: `Line type: ${lineType}` });
      }
      const swapped = sim?.swapped_in_period ?? sim?.swappedInPeriod;
      if (swapped === true) {
        signals.push({ code: "recent_sim_swap", evidence: `SIM swapped within ${sim.swapped_period || sim.swappedPeriod || "recent period"}` });
      }
    } catch (err) {
      facts.lookup = { error: err.message };
    }
  }
  return { signals, facts };
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error("lookup timeout")), ms))]);
}
