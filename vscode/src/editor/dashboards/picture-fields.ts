export function pictureFields(type: unknown) {
  switch (type) {
    case "picture":
      return ["image_entity"];
    case "picture-entity":
      return ["camera_image"];
    case "picture-glance":
    case "picture-elements":
      return ["image_entity", "camera_image"];
    default:
      return [];
  }
}
