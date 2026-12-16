import { Injectable } from '@nestjs/common';

/** Set once the instance has started to shut down; readiness answers 503 from then on. */
@Injectable()
export class DrainState {
  private active = false;

  get draining(): boolean {
    return this.active;
  }

  begin(): void {
    this.active = true;
  }
}
