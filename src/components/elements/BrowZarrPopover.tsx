import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button-enhanced";
import { Separator } from "@/components/ui/separator";
import Link from "next/link";
import { FaGithub } from "react-icons/fa";

export function BrowZarrPopover() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="cursor-pointer font-medium text-muted-foreground hover:text-foreground transition"
        >
          Pelagic
        </Button>
      </PopoverTrigger>

      <PopoverContent className="w-full max-w-sm md:max-w-md max-h-[80vh] p-6 rounded-2xl shadow-lg overflow-y-auto">
        <div className="flex items-start justify-between gap-4">
          <h2 className="text-xl font-semibold">Pelagic</h2>
          <span className="text-xs text-muted-foreground shrink-0">
            © 2026 layne
          </span>
        </div>

        <Separator className="my-2" />

        <div className="grid grid-cols-1 gap-4 my-3">
          <p className="text-sm text-muted-foreground">
            Pelagic is a desktop WebGPU toolkit for visualizing, exploring, and analyzing multidimensional <strong className="font-bold text-teal-600">NetCDF</strong> and <strong className="font-bold text-orange-600">Zarr</strong> datasets.
          </p>

          <Button className="w-full cursor-pointer" variant="pink" asChild>
            <Link href="https://github.com/layne1202/browzarr-desktop" target="_blank">
              <span className="flex items-center justify-center gap-2 text-white">
                <FaGithub className="h-4 w-4" />
                GitHub
              </span>
            </Link>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
