declare module "pg" {
  export interface PoolConfig {
    connectionString?: string;
    max?: number;
    options?: string;
  }

  export interface QueryResult<Row = Record<string, any>> {
    rows: Row[];
    rowCount: number | null;
  }

  export interface PoolClient {
    query<Row = Record<string, any>>(
      text: string,
      values?: unknown[],
    ): Promise<QueryResult<Row>>;
    release(): void;
  }

  export class Pool {
    constructor(config?: PoolConfig);
    query<Row = Record<string, any>>(
      text: string,
      values?: unknown[],
    ): Promise<QueryResult<Row>>;
    connect(): Promise<PoolClient>;
    end(): Promise<void>;
  }
}
