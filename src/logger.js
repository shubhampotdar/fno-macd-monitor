/**
 * Line logger with IST timestamps. Writes to stdout and to a file that rotates at
 * `maxBytes` (one previous file is kept as monitor.log.1).
 */
import { appendFileSync, existsSync, renameSync, statSync } from 'node:fs';
import { istParts } from './market-time.js';

export function createLogger(file, { maxBytes = 5 * 1024 * 1024 } = {}) {
  let writesSinceCheck = 0;

  function rotateIfLarge() {
    if (++writesSinceCheck < 200) return;
    writesSinceCheck = 0;
    try {
      if (existsSync(file) && statSync(file).size > maxBytes) renameSync(file, `${file}.1`);
    } catch {
      // rotation is best effort
    }
  }

  return function log(message) {
    const { date, hms } = istParts();
    const line = `${date} ${hms}  ${message}`;
    try {
      console.log(line);
    } catch {
      // no console when running hidden on Windows
    }
    if (!file) return;
    try {
      appendFileSync(file, `${line}\n`);
      rotateIfLarge();
    } catch {
      // logging must never take the app down
    }
  };
}
