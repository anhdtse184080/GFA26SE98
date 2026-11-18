/** Header glTF binary: magic `glTF`, version (uint32 LE) = 2, length (uint32 LE) = kích thước file. */
const GLB_MAGIC = Buffer.from('glTF', 'ascii');
const GLB_HEADER_BYTES = 12;
const GLB_VERSION = 2;

export const GLB_CONTENT_TYPE = 'model/gltf-binary';

/** File là glTF binary v2 hợp lệ (header, `length` khai báo khớp kích thước) và không vượt `maxBytes`. */
export function isGlb(data: Buffer, maxBytes: number): boolean {
  return (
    data.length >= GLB_HEADER_BYTES &&
    data.length <= maxBytes &&
    data.subarray(0, GLB_MAGIC.length).equals(GLB_MAGIC) &&
    data.readUInt32LE(4) === GLB_VERSION &&
    data.readUInt32LE(8) === data.length
  );
}
