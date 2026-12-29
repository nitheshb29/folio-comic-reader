declare module "unrar-js/lib/RarUnpack" {
  function unpack(entry: {
    fileData: Uint8Array;
    filename: string;
    header: { unpVer: number; unpackedSize: number; LHD_SOLID: boolean };
  }): Uint8Array;
  export default unpack;
}
declare module "unrar-js/lib/RarUtils" {
  const utils: { reset(): void };
  export default utils;
}
