// Makes features/structures/legacy-blocks.json.gz: which block each number (id * 16 + data) meant until Java 1.12.
// This never changes, so there is no need to run it for new Minecraft versions.
// Asks Mojang's own converter in the Java server. Needs a JDK, and the server started once, which unpacks its parts:
//   java -cp "versions/<version>/server-<version>.jar;libraries/<all jars>" LegacyBlocks.java <file>
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.StringJoiner;
import java.util.TreeMap;
import java.util.zip.GZIPOutputStream;
import net.minecraft.util.datafix.fixes.BlockStateData;

public class LegacyBlocks {
  /** The converter uses names of an early 1.13, other parts of the game change them later. */
  static String nameNow(String name, Map<String, String> properties) {
    // The kind of a head and what is in a pot are not in the number.
    if (name.startsWith("%%")) return properties.get("facing").matches("up|down") ? "skeleton_skull" : "skeleton_wall_skull";
    return switch (name) {
      case "potted_cactus" -> "flower_pot";
      case "mob_spawner" -> "spawner";
      case "portal" -> "nether_portal";
      case "melon_block" -> "melon";
      case "stone_slab" -> "smooth_stone_slab";
      default -> name.replaceFirst("_bark$", "_wood");
    };
  }

  public static void main(String[] args) throws Exception {
    var all = new StringJoiner(",\n", "[\n", "\n]\n");
    for (int id = 0; id < 4096; id++) {
      var tag = BlockStateData.getTag(id);
      String name = tag.get("Name").asString("").replace("minecraft:", "");
      Map<String, String> properties = new TreeMap<>(tag.get("Properties").asMap(k -> k.asString(""), v -> v.asString("")));
      var text = new StringJoiner(",", "[", "]").setEmptyValue("");
      properties.forEach((key, value) -> text.add(key + "=" + value));
      all.add('"' + nameNow(name, properties) + text + '"');
    }
    try (var out = new GZIPOutputStream(new FileOutputStream(args[0]))) {
      out.write(all.toString().getBytes(StandardCharsets.UTF_8));
    }
  }
}
