/** The program on a publisher's site and the command that installs it: one number for both. Shown at /.axp/key. */
export const VERSION = '0.3.4';
/**
 * The oldest version that can read everything this one writes. Nobody can go back further than this. A small update only ever ADDS fields, so
 * it leaves this number alone; one that changes or leaves out something stored sets it to itself, and says so in its notes. So does one
 * that adds, renames or removes a class of Durable Objects: Cloudflare can't go back behind that.
 */
export const BACK_TO = '0.2.0'; // 0.1.0 doesn't know keys for live data and would leave them lying in the storage
