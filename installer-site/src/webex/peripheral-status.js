export const peripheralStatusNames = Object.freeze(
  [
    ...['Type', 'Name', 'Model', 'Role', 'SerialNumber', 'ID', 'Status'].map((field) => 'Peripherals.ConnectedDevice[*].' + field),
    ...['Connected', 'Model', 'SerialNumber'].map((field) => 'Cameras.Camera[*].' + field),
  ],
);
