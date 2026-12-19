// `GET /system/status`: the *System* section of the admin's System page (M14, PRD PLT-05,
// PLT-06). Read only; times are instants (ISO 8601), shown in `time_zone`.

export type JobRun = {
  name: string;
  last_started_at: string | null;
  last_finished_at: string | null;
  last_status: 'running' | 'succeeded' | 'failed' | null;
  last_error: string | null;
};

export type SystemStatus = {
  /** ManQI's version (package.json). */
  version: string;
  /** The latest applied migration and how many are pending (0 while ManQI runs normally). */
  migrations: { latest: string | null; pending: number };
  /** PostgreSQL's `server_version`, e.g. `18.1`. */
  postgres_version: string;
  /** The server's time zone. */
  time_zone: string;
  data_dir: {
    /** MANQI_DATA_DIR. */
    path: string;
    /** Free and total space of its disk; null when they cannot be read. */
    disk_free_bytes: number | null;
    disk_total_bytes: number | null;
    /** Uploaded files (photos, attachments), from the `files` table. */
    files_count: number;
    files_bytes: number;
  };
  /** `off` with MANQI_MQTT_MODE=off; else whether the broker listens or the client is connected. */
  mqtt: 'off' | 'ok' | 'error';
  scheduler_last_tick_at: string | null;
  /** Every background job's last run, by name. */
  jobs: JobRun[];
};
