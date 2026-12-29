/** Stand-ins for the forms of @minecraft/server-ui. Players answer them with functions, in turn. */
class Observable<T> {
  private listeners: ((value: T) => void)[] = [];
  constructor(private data: T, readonly options?: { clientWritable: boolean }) {}
  getData = () => this.data;
  setData = (value: T) => {
    if (value === this.data) return;
    this.data = value;
    for (const listener of this.listeners) listener(value);
  };
  subscribe = (listener: (value: T) => void) => (this.listeners.push(listener), listener);
}
const textOf = (label: unknown) => String(label instanceof Observable ? label.getData() : label);
interface Button {
  label: string;
  onClick: () => void;
  options?: { disabled?: boolean };
}

export type Answer = (form: ShownForm) => void;
export type ShownForm = InstanceType<ReturnType<typeof fakeForms>['CustomForm']>;

export function fakeForms(answers: Answer[], seen: string[]) {
  class CustomForm {
    private texts: unknown[] = [];
    private buttons: Button[] = [];
    private controls = new Map<string, Observable<never>>();
    private showing = false;
    constructor(readonly player: unknown, readonly title: string) {}
    label = (text: unknown) => (this.texts.push(text), this);
    header = this.label;
    divider = () => this;
    closeButton = () => this;
    button = (label: string, onClick: () => void, options?: Button['options']) => (this.buttons.push({ label, onClick, options }), this);
    multiButtonRow = (row: Button[]) => {
      if (row.length > 3) throw new Error('At most three buttons');
      this.buttons.push(...row);
      return this;
    };
    private control = (label: string, value: Observable<never>) => {
      if (!value.options?.clientWritable) throw new Error(`Players can't change "${label}"`);
      this.controls.set(label, value);
      return this;
    };
    toggle = this.control;
    slider = this.control;
    dropdown = this.control;
    isShowing = () => this.showing;
    close = () => {
      if (!this.showing) throw new Error('Not shown');
      this.showing = false;
    };
    show = async () => {
      this.showing = true;
      seen.push(this.text());
      answers.shift()?.(this);
      this.showing = false;
    };

    // What tests use.
    text = () => [this.title, ...this.texts.map(textOf), ...this.buttons.map((b) => b.label)].join('|');
    press = (label: string) => {
      const button = this.buttons.find((b) => b.label.startsWith(label));
      if (!button || button.options?.disabled) throw new Error(`No button "${label}" in ${this.text()}`);
      button.onClick();
    };
    set = (label: string, value: unknown) => {
      const control = this.controls.get(label);
      if (!control) throw new Error(`No control "${label}" in ${this.text()}`);
      control.setData(value as never);
    };
  }
  return { CustomForm, ObservableBoolean: Observable, ObservableNumber: Observable, ObservableString: Observable };
}
