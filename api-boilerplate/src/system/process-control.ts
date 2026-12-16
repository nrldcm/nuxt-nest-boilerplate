import { Injectable } from '@nestjs/common';

/** The only place that ends the process. Tests replace `exit`. */
@Injectable()
export class ProcessControl {
  exit(code: number): void {
    process.exit(code);
  }
}
